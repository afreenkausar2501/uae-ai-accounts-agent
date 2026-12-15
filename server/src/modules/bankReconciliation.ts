import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { AuthRequest } from '../middleware/auth';
import { uploadDocument } from '../middleware/upload';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapBankStatement, mapBankTransaction, mapReconciliation } from '../db/mappers';
import { extractDocumentContent } from '../document-processing/documentExtractor';
import { storeFileReference } from '../services/storageService';
import { generateCode } from '../utils/idGenerator';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { createApprovalRequest } from '../approval/approvalService';
import { recordAudit } from '../services/auditService';

const router = createAsyncRouter();

function parsePdfLinesToTransactions(rawText: string) {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const parsed: Array<{ date: Date; description: string; direction: 'debit' | 'credit'; amountAED: number; reference?: string }> = [];

  for (const line of lines) {
    const match = line.match(/^(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})\s+(.+?)\s+(DEBIT|CREDIT|DR|CR)?\s*([\d,]+\.\d{2}|\d[\d,]*)$/i);
    if (match) {
      const [, rawDate, desc, dirRaw, amtRaw] = match;
      const amountAED = Number(amtRaw.replace(/,/g, ''));
      const d = new Date(rawDate);
      if (Number.isFinite(amountAED) && amountAED > 0 && !Number.isNaN(d.getTime())) {
        const direction = dirRaw && /cr|credit/i.test(dirRaw) ? 'credit' : 'debit';
        parsed.push({ date: d, description: desc.trim(), direction, amountAED });
      }
    }
  }
  return parsed;
}

router.get('/statements', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('bank_statements')
    .select('*, companies(id, name)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List bank statements');
  res.json({ statements: (data || []).map(mapBankStatement) });
});

router.get('/reconciliations', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('reconciliations')
    .select('*, companies(id, name), bank_statements(id, bank_name, account_number, period_start, period_end)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List reconciliations');
  res.json({ reconciliations: (data || []).map(mapReconciliation) });
});

router.get('/statements/:statementId/transactions', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('bank_transactions')
    .select('*, financial_records(id, record_number, description, amount_aed, total_amount_aed, transaction_date, type)')
    .eq('statement_id', req.params.statementId)
    .is('deleted_at', null)
    .order('transaction_date', { ascending: true });
  assertNoDbError(error, 'List bank transactions');
  res.json({ transactions: (data || []).map(mapBankTransaction) });
});

router.post('/statements/upload', uploadDocument.single('file'), async (req: AuthRequest, res: Response) => {
  if (!req.file) throw new AppError('Bank statement file is required.', 400);
  const { companyId, bankName, accountNumber, iban, periodStart, periodEnd, openingBalanceAED, closingBalanceAED } = req.body;
  if (!companyId || !bankName || !accountNumber) {
    throw new AppError('companyId, bankName, and accountNumber are required.', 400);
  }

  const supabase = getSupabaseAdmin();
  const { data: company } = await supabase.from('companies').select('id').eq('id', companyId).is('deleted_at', null).maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const extracted = await extractDocumentContent(req.file.path, req.file.originalname);
  const stored = await storeFileReference(req.file.path, req.file.originalname, req.file.size, {
    kind: 'documents',
    companyId: company.id,
    contentType: req.file.mimetype,
  });

  const { data: stmtRow, error: stmtErr } = await supabase
    .from('bank_statements')
    .insert({
      company_id: company.id,
      bank_name: bankName,
      account_number: accountNumber,
      iban: iban || null,
      period_start: (periodStart ? new Date(periodStart) : new Date(Date.now() - 30 * 86400000)).toISOString().slice(0, 10),
      period_end: (periodEnd ? new Date(periodEnd) : new Date()).toISOString().slice(0, 10),
      opening_balance_aed: Number(openingBalanceAED || 0),
      closing_balance_aed: Number(closingBalanceAED || 0),
      file_name: req.file.originalname,
      file_path: stored.filePath,
      storage_bucket: stored.bucket || null,
      file_type: extracted.extension,
      extraction_method: extracted.extractionMethod,
      status: 'parsed',
    })
    .select('*')
    .single();
  assertNoDbError(stmtErr, 'Create bank statement');

  const txDocs: Record<string, unknown>[] = [];
  if (extracted.rows.length > 0) {
    for (const row of extracted.rows) {
      const debit = Number(String(row.debit ?? row.Debit ?? row.withdrawal ?? 0).replace(/,/g, '')) || 0;
      const credit = Number(String(row.credit ?? row.Credit ?? row.deposit ?? 0).replace(/,/g, '')) || 0;
      const singleAmt = Number(String(row.amount ?? row.Amount ?? row.amountAED ?? 0).replace(/,/g, '')) || 0;
      const direction: 'debit' | 'credit' =
        credit > 0 ? 'credit' : debit > 0 ? 'debit' : String(row.direction ?? row.type ?? '').toLowerCase().includes('cr') ? 'credit' : 'debit';
      const amountAED = credit > 0 ? credit : debit > 0 ? debit : Math.abs(singleAmt);
      if (!amountAED) continue;

      const d = new Date(String(row.date ?? row.Date ?? row.transactionDate ?? new Date().toISOString()));
      txDocs.push({
        company_id: company.id,
        statement_id: stmtRow.id,
        transaction_date: (Number.isNaN(d.getTime()) ? new Date() : d).toISOString().slice(0, 10),
        description: String(row.description ?? row.Description ?? row.narration ?? 'Bank Transaction'),
        reference: row.reference ? String(row.reference) : null,
        direction,
        amount_aed: amountAED,
        balance_aed: row.balance ? Number(String(row.balance).replace(/,/g, '')) : null,
      });
    }
  } else {
    for (const item of parsePdfLinesToTransactions(extracted.rawText)) {
      txDocs.push({
        company_id: company.id,
        statement_id: stmtRow.id,
        transaction_date: item.date.toISOString().slice(0, 10),
        description: item.description,
        reference: item.reference || null,
        direction: item.direction,
        amount_aed: item.amountAED,
      });
    }
  }

  let insertedTxs: Record<string, any>[] = [];
  if (txDocs.length > 0) {
    const { data: txRows, error: txErr } = await supabase.from('bank_transactions').insert(txDocs).select('*');
    assertNoDbError(txErr, 'Insert bank transactions');
    insertedTxs = txRows || [];
  }

  const { data: updatedStmt, error: cntErr } = await supabase
    .from('bank_statements')
    .update({ transaction_count: insertedTxs.length })
    .eq('id', stmtRow.id)
    .select('*')
    .single();
  assertNoDbError(cntErr, 'Update statement transaction count');

  res.status(201).json({
    statement: mapBankStatement(updatedStmt),
    transactionCount: insertedTxs.length,
    transactions: insertedTxs.map(mapBankTransaction),
  });
});

router.post('/reconcile/:statementId', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: statement, error: stmtErr } = await supabase
    .from('bank_statements')
    .select('*')
    .eq('id', req.params.statementId)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(stmtErr, 'Fetch bank statement');
  if (!statement) throw new AppError('Bank statement not found', 404);

  const [txRes, bookRes] = await Promise.all([
    supabase
      .from('bank_transactions')
      .select('*')
      .eq('statement_id', statement.id)
      .is('deleted_at', null)
      .order('transaction_date', { ascending: true }),
    supabase
      .from('financial_records')
      .select('*')
      .eq('company_id', statement.company_id)
      .is('deleted_at', null)
      .order('transaction_date', { ascending: true }),
  ]);

  assertNoDbError(txRes.error, 'Fetch bank transactions');
  assertNoDbError(bookRes.error, 'Fetch book financial records');

  const bankTxs = txRes.data || [];
  const bookRecords = bookRes.data || [];

  const seenBankSig = new Map<string, number>();
  const usedBookIds = new Set<string>();
  const matchRowsToInsert: Array<Record<string, unknown>> = [];

  let matchedCount = 0;
  let unmatchedCount = 0;
  let duplicateCount = 0;
  let mismatchCount = 0;

  for (const tx of bankTxs) {
    const txDateStr = String(tx.transaction_date).slice(0, 10);
    const sig = `${txDateStr}|${tx.direction}|${Number(tx.amount_aed)}|${String(tx.description).toLowerCase()}`;
    const count = (seenBankSig.get(sig) || 0) + 1;
    seenBankSig.set(sig, count);

    if (count > 1) {
      await supabase
        .from('bank_transactions')
        .update({ is_duplicate: true, match_status: 'duplicate', mismatch_reason: 'Duplicate entry in bank statement' })
        .eq('id', tx.id);
      matchRowsToInsert.push({
        bank_transaction_id: tx.id,
        financial_record_id: null,
        match_type: 'duplicate',
        matched_amount_aed: Number(tx.amount_aed),
        notes: 'Duplicate entry in bank statement',
      });
      duplicateCount++;
      continue;
    }

    const expectedBookType = tx.direction === 'credit' ? 'income' : 'expense';
    const txAmt = Number(tx.amount_aed);
    const txTime = new Date(tx.transaction_date).getTime();

    const exactMatch = bookRecords.find((b) => {
      if (usedBookIds.has(b.id)) return false;
      if (b.type !== expectedBookType) return false;
      const amtDiff = Math.abs(Number(b.total_amount_aed) - txAmt);
      const dayDiff = Math.abs(new Date(b.transaction_date).getTime() - txTime) / 86400000;
      return amtDiff <= 0.05 && dayDiff <= 5;
    });

    if (exactMatch) {
      usedBookIds.add(exactMatch.id);
      await Promise.all([
        supabase
          .from('bank_transactions')
          .update({ match_status: 'matched', matched_financial_record_id: exactMatch.id, mismatch_reason: null })
          .eq('id', tx.id),
        supabase.from('financial_records').update({ reconciled: true }).eq('id', exactMatch.id),
      ]);
      matchRowsToInsert.push({
        bank_transaction_id: tx.id,
        financial_record_id: exactMatch.id,
        match_type: 'auto',
        matched_amount_aed: txAmt,
      });
      matchedCount++;
      continue;
    }

    const nearMatch = bookRecords.find((b) => {
      if (usedBookIds.has(b.id)) return false;
      if (tx.reference && b.reference_number && tx.reference === b.reference_number) return true;
      return Math.abs(Number(b.total_amount_aed) - txAmt) <= 0.05;
    });

    if (nearMatch) {
      const amtDiff = Math.abs(Number(nearMatch.total_amount_aed) - txAmt);
      const dayDiff = Math.round(Math.abs(new Date(nearMatch.transaction_date).getTime() - txTime) / 86400000);
      const reason =
        amtDiff > 0.05
          ? `Amount mismatch vs book ${nearMatch.record_number} (diff: ${amtDiff.toFixed(2)} AED)`
          : `Date mismatch vs book ${nearMatch.record_number} (${dayDiff} days apart)`;

      await supabase.from('bank_transactions').update({ match_status: 'mismatch', mismatch_reason: reason }).eq('id', tx.id);
      matchRowsToInsert.push({
        bank_transaction_id: tx.id,
        financial_record_id: nearMatch.id,
        match_type: 'mismatch',
        matched_amount_aed: txAmt,
        notes: reason,
      });
      mismatchCount++;
      continue;
    }

    await supabase.from('bank_transactions').update({ match_status: 'unmatched' }).eq('id', tx.id);
    matchRowsToInsert.push({
      bank_transaction_id: tx.id,
      financial_record_id: null,
      match_type: 'unmatched',
      matched_amount_aed: txAmt,
    });
    unmatchedCount++;
  }

  const bookNet = bookRecords.reduce(
    (acc, r) => (r.type === 'income' ? acc + Number(r.total_amount_aed) : r.type === 'expense' ? acc - Number(r.total_amount_aed) : acc),
    0
  );
  const bankClosing = Number(statement.closing_balance_aed);
  const varianceAED = Number((bankClosing - bookNet).toFixed(2));

  await supabase.from('bank_statements').update({ status: 'reconciling' }).eq('id', statement.id);

  const { data: recRow, error: recErr } = await supabase
    .from('reconciliations')
    .insert({
      company_id: statement.company_id,
      statement_id: statement.id,
      reconciliation_number: generateCode('REC'),
      total_bank_transactions: bankTxs.length,
      matched_count: matchedCount,
      unmatched_count: unmatchedCount,
      duplicate_count: duplicateCount,
      mismatch_count: mismatchCount,
      bank_closing_balance_aed: bankClosing,
      book_closing_balance_aed: Number(bookNet.toFixed(2)),
      variance_aed: varianceAED,
      status: 'draft',
    })
    .select('*')
    .single();
  assertNoDbError(recErr, 'Create reconciliation');

  if (matchRowsToInsert.length > 0) {
    const { error: mErr } = await supabase
      .from('reconciliation_matches')
      .insert(matchRowsToInsert.map((m) => ({ ...m, reconciliation_id: recRow.id })));
    assertNoDbError(mErr, 'Insert reconciliation matches');
  }

  const reportDoc = await generateStructuredPdfDocument({
    companyId: statement.company_id,
    module: 'bank-reconciliation',
    sourceEntityType: 'Reconciliation',
    sourceEntityId: recRow.id,
    documentCategory: 'reconciliation_report',
    title: `Bank Reconciliation Report - ${recRow.reconciliation_number}`,
    subtitle: `${statement.bank_name} (${statement.account_number})`,
    metadataRows: [
      { label: 'Bank Transactions', value: String(bankTxs.length) },
      { label: 'Matched', value: String(matchedCount) },
      { label: 'Unmatched', value: String(unmatchedCount) },
      { label: 'Mismatches / Duplicates', value: `${mismatchCount} / ${duplicateCount}` },
      { label: 'Variance (AED)', value: `${varianceAED.toFixed(2)} AED` },
    ],
    sections: [
      {
        heading: 'Reconciliation Summary',
        body: `Bank Closing Balance: ${bankClosing.toFixed(2)} AED\nBook Computed Net: ${bookNet.toFixed(2)} AED\nVariance: ${varianceAED.toFixed(2)} AED\nStatus: Pending Admin Review and Approval.`,
      },
    ],
  });

  const { data: finalRec } = await supabase
    .from('reconciliations')
    .update({ report_document_id: reportDoc.id })
    .eq('id', recRow.id)
    .select('*')
    .single();

  const { data: refreshedTxs } = await supabase
    .from('bank_transactions')
    .select('*')
    .eq('statement_id', statement.id)
    .is('deleted_at', null)
    .order('transaction_date', { ascending: true });

  res.json({
    reconciliation: mapReconciliation(finalRec || recRow),
    transactions: (refreshedTxs || []).map(mapBankTransaction),
    reportDocumentId: reportDoc.id,
  });
});

router.post('/manual-match', async (req: AuthRequest, res: Response) => {
  const { bankTransactionId, financialRecordId } = req.body as { bankTransactionId: string; financialRecordId: string };
  const supabase = getSupabaseAdmin();
  const [txRes, recRes] = await Promise.all([
    supabase.from('bank_transactions').select('*').eq('id', bankTransactionId).is('deleted_at', null).maybeSingle(),
    supabase.from('financial_records').select('*').eq('id', financialRecordId).is('deleted_at', null).maybeSingle(),
  ]);
  if (!txRes.data || !recRes.data) throw new AppError('Transaction or financial record not found', 404);

  const [updTx] = await Promise.all([
    supabase
      .from('bank_transactions')
      .update({ match_status: 'manual_matched', matched_financial_record_id: recRes.data.id, mismatch_reason: null })
      .eq('id', txRes.data.id)
      .select('*')
      .single(),
    supabase.from('financial_records').update({ reconciled: true }).eq('id', recRes.data.id),
  ]);
  assertNoDbError(updTx.error, 'Manual match bank transaction');
  res.json({ transaction: mapBankTransaction(updTx.data) });
});

router.post('/:reconciliationId/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: reconciliation, error } = await supabase
    .from('reconciliations')
    .update({ status: 'pending_approval' })
    .eq('id', req.params.reconciliationId)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();
  assertNoDbError(error, 'Request reconciliation approval');
  if (!reconciliation) throw new AppError('Reconciliation not found', 404);

  const approval = await createApprovalRequest({
    companyId: reconciliation.company_id,
    module: 'bank-reconciliation',
    entityType: 'Reconciliation',
    entityId: reconciliation.id,
    actionType: 'APPROVE_RECONCILIATION',
    title: `Bank Reconciliation ${reconciliation.reconciliation_number}`,
    summary: `Matched ${reconciliation.matched_count}/${reconciliation.total_bank_transactions} txns. Variance: ${reconciliation.variance_aed} AED.`,
    requestedBy: req.admin!.email,
  });

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: reconciliation.company_id,
    module: 'bank-reconciliation',
    action: 'REQUEST_RECONCILIATION_APPROVAL',
    entityType: 'Reconciliation',
    entityId: reconciliation.id,
    ipAddress: req.ip,
  });

  res.json({ reconciliation: mapReconciliation(reconciliation), approval });
});

export default router;
