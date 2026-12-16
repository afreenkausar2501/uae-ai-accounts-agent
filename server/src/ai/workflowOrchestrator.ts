import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapCompany } from '../db/mappers';
import {
  calculateCorporateTax,
  evaluateVATEligibility,
  validateUAETRN,
} from '../config/uaeTaxRules';
import { resolveApprovedTaxRules } from '../services/taxRuleService';
import { ExtractedDocumentResult } from '../document-processing/documentExtractor';
import { storeFileReference } from '../services/storageService';
import { computeExpiryStatus } from '../modules/expiryDocuments';
import { generateStructuredPdfDocument, generateTaxInvoicePdf } from '../services/pdfGenerator';
import { createApprovalRequest } from '../approval/approvalService';
import { createNotification, recordAudit } from '../services/auditService';
import { generateCode } from '../utils/idGenerator';
import { callConfiguredLLM, getAIStatus } from './llmProvider';
import { IAdmin } from '../types/models';

export interface UploadedFileInput {
  path: string;
  originalname: string;
  mimetype: string;
  size: number;
  extracted: ExtractedDocumentResult;
}

export interface TimelineStep {
  step: number;
  module: string;
  label: string;
  status: 'completed' | 'failed' | 'needs_approval' | 'skipped';
  detail: string;
}

export interface OrchestrationResult {
  company: ReturnType<typeof mapCompany> | null;
  executedModules: string[];
  timeline: TimelineStep[];
  completedTasks: string[];
  failedTasks: string[];
  missingFields: string[];
  inconsistencies: string[];
  extractedDocuments: Array<{
    documentId: string | null;
    fileName: string;
    documentType: string;
    extractionMethod: string;
    confidence: number;
    storageDriver: string;
    storageBucket?: string;
    filePath: string;
    detectedFields: ExtractedDocumentResult['detectedFields'];
    rowsCount: number;
    isDuplicate: boolean;
  }>;
  generatedDocuments: Array<{
    id: string;
    title: string;
    category: string;
    module: string;
  }>;
  approvalsCreated: Array<{
    id: string;
    title: string;
    module: string;
    status: string;
  }>;
  computedFigures: Record<string, unknown>;
}

const MODULE_LABELS: Record<string, string> = {
  'data-entry': 'Data Entry',
  'data-verification': 'Data Verification',
  'bank-reconciliation': 'Bank Reconciliation',
  'invoice-creation': 'Invoice Creation',
  'vat-declaration': 'VAT Registration Declaration',
  'vat-registration': 'VAT Registration',
  'vat-filing': 'Checking VAT Filing Company',
  'ct-filing': 'Checking CT Filing Company',
  'expiry-documents': 'Finding Expiry Documents',
  'ct-registration': 'CT Registration',
  compliance: 'Creating Compliance',
  'fta-reconsideration': 'Tax Reconsideration Letter for FTA',
  deregistration: 'De-Registration',
  'deregistration-declaration': 'Declaration for De-Registration',
  'stamp-sign': 'Create Stamp and Sign',
};

export function planOrchestrationModules(
  instruction: string,
  files: UploadedFileInput[],
  primarySlug: string
): string[] {
  const q = instruction.toLowerCase();
  const isFullFolder =
    files.length > 1 ||
    q.includes('process this company') ||
    q.includes('process these uploaded documents') ||
    q.includes("company's documents") ||
    q.includes('all company information') ||
    q.includes('all required compliance') ||
    q.includes('complete document') ||
    q.includes('entire folder') ||
    q.includes('everything');

  const modules = new Set<string>();

  if (files.length > 0) {
    modules.add('data-entry');
    modules.add('expiry-documents');
    modules.add('data-verification');
  }

  const hasBankStmt = files.some((f) => f.extracted.detectedDocumentType === 'bank_statement' || f.extracted.parsedTransactions.length > 0);
  const hasVatDoc = files.some((f) => f.extracted.detectedDocumentType === 'vat_certificate');
  const hasCtDoc = files.some((f) => f.extracted.detectedDocumentType === 'ct_certificate');
  const hasFtaNotice = files.some((f) => f.extracted.detectedDocumentType === 'fta_notice');
  const hasInvoiceDoc = files.some((f) => f.extracted.detectedDocumentType === 'invoice');

  // Always auto-trigger document-type workflows regardless of wording
  if (hasBankStmt) modules.add('bank-reconciliation');
  if (hasFtaNotice) modules.add('fta-reconsideration');

  if (isFullFolder) {
    modules.add('data-entry');
    modules.add('expiry-documents');
    modules.add('data-verification');
    if (hasVatDoc || q.includes('vat')) modules.add('vat-declaration');
    if (hasCtDoc || q.includes('corporate tax') || q.includes('ct')) modules.add('ct-filing');
    if (hasInvoiceDoc && q.includes('invoice')) modules.add('invoice-creation');
    modules.add('compliance');
  } else {
    modules.add(primarySlug);
    if (hasInvoiceDoc && q.includes('invoice')) modules.add('invoice-creation');
  }

  return Array.from(modules);
}

export async function orchestrateAutomatedWorkflow(params: {
  admin: IAdmin;
  instruction: string;
  companyId?: string;
  primaryModule: string;
  files: UploadedFileInput[];
}): Promise<OrchestrationResult> {
  const supabase = getSupabaseAdmin();
  const timeline: TimelineStep[] = [];
  const completedTasks: string[] = [];
  const failedTasks: string[] = [];
  const missingFields: string[] = [];
  const inconsistencies: string[] = [];
  const extractedDocuments: OrchestrationResult['extractedDocuments'] = [];
  const generatedDocuments: OrchestrationResult['generatedDocuments'] = [];
  const approvalsCreated: OrchestrationResult['approvalsCreated'] = [];
  const computedFigures: Record<string, unknown> = {};

  let stepCounter = 1;
  const pushStep = (module: string, status: TimelineStep['status'], detail: string) => {
    timeline.push({
      step: stepCounter++,
      module,
      label: MODULE_LABELS[module] || module,
      status,
      detail,
    });
    if (status === 'completed' || status === 'needs_approval') completedTasks.push(`${MODULE_LABELS[module] || module}: ${detail}`);
    if (status === 'failed') failedTasks.push(`${MODULE_LABELS[module] || module}: ${detail}`);
  };

  // Merge extracted fields across all uploaded documents
  const mergedFields = {
    companyName: undefined as string | undefined,
    trn: undefined as string | undefined,
    corporateTaxTrn: undefined as string | undefined,
    tradeLicenseNumber: undefined as string | undefined,
    emirate: undefined as string | undefined,
    address: undefined as string | undefined,
    email: undefined as string | undefined,
    phone: undefined as string | undefined,
    expiryDate: undefined as string | undefined,
    iban: undefined as string | undefined,
    ftaDecisionReference: undefined as string | undefined,
    penaltyAmountAED: undefined as number | undefined,
  };

  for (const f of params.files) {
    const df = f.extracted.detectedFields;
    if (df.companyName && !mergedFields.companyName) mergedFields.companyName = df.companyName;
    if (df.trn && !mergedFields.trn) mergedFields.trn = df.trn;
    if (df.corporateTaxTrn && !mergedFields.corporateTaxTrn) mergedFields.corporateTaxTrn = df.corporateTaxTrn;
    if (df.tradeLicenseNumber && !mergedFields.tradeLicenseNumber) mergedFields.tradeLicenseNumber = df.tradeLicenseNumber;
    if (df.emirate && !mergedFields.emirate) mergedFields.emirate = df.emirate;
    if (df.address && !mergedFields.address) mergedFields.address = df.address;
    if (df.emails[0] && !mergedFields.email) mergedFields.email = df.emails[0];
    if (df.phones[0] && !mergedFields.phone) mergedFields.phone = df.phones[0];
    if (df.expiryDate && !mergedFields.expiryDate) mergedFields.expiryDate = df.expiryDate;
    if (df.iban && !mergedFields.iban) mergedFields.iban = df.iban;
    if (df.ftaDecisionReference && !mergedFields.ftaDecisionReference) mergedFields.ftaDecisionReference = df.ftaDecisionReference;
    if (typeof df.penaltyAmountAED === 'number' && mergedFields.penaltyAmountAED === undefined) {
      mergedFields.penaltyAmountAED = df.penaltyAmountAED;
    }
    if (df.uncertainFields.length > 0) {
      missingFields.push(...df.uncertainFields.map((u) => `Uncertain in ${f.originalname}: ${u}`));
    }
  }

  // 1. Resolve or auto-create Company in Supabase
  let companyRow: Record<string, any> | null = null;
  if (params.companyId) {
    const { data } = await supabase.from('companies').select('*').eq('id', params.companyId).is('deleted_at', null).maybeSingle();
    companyRow = data;
  }
  if (!companyRow && mergedFields.trn) {
    const { data } = await supabase.from('companies').select('*').eq('trn', mergedFields.trn).is('deleted_at', null).maybeSingle();
    companyRow = data;
  }
  if (!companyRow && mergedFields.tradeLicenseNumber) {
    const { data } = await supabase
      .from('companies')
      .select('*')
      .eq('trade_license_number', mergedFields.tradeLicenseNumber)
      .is('deleted_at', null)
      .maybeSingle();
    companyRow = data;
  }
  if (!companyRow && mergedFields.companyName) {
    const { data } = await supabase
      .from('companies')
      .select('*')
      .ilike('name', `%${mergedFields.companyName.slice(0, 40)}%`)
      .is('deleted_at', null)
      .limit(1);
    companyRow = data?.[0] || null;
  }

  const modulesToRun = planOrchestrationModules(params.instruction, params.files, params.primaryModule);

  // Auto-create company if extracted data identifies a new company
  if (!companyRow && (mergedFields.companyName || mergedFields.tradeLicenseNumber)) {
    const newName = mergedFields.companyName || `UAE Entity (${mergedFields.tradeLicenseNumber})`;
    const newLicense = mergedFields.tradeLicenseNumber || `PENDING-${Date.now().toString().slice(-6)}`;
    if (!mergedFields.tradeLicenseNumber) missingFields.push('Trade License Number (flagged for review)');
    if (!mergedFields.email) missingFields.push('Company Email (flagged for review)');
    if (!mergedFields.address) missingFields.push('Company Address (flagged for review)');

    const { data: createdComp, error: compCreateErr } = await supabase
      .from('companies')
      .insert({
        company_code: generateCode('COMP'),
        name: newName,
        trn: mergedFields.trn || null,
        corporate_tax_trn: mergedFields.corporateTaxTrn || null,
        trade_license_number: newLicense,
        trade_license_expiry: mergedFields.expiryDate || null,
        emirate: mergedFields.emirate || 'Dubai',
        address: mergedFields.address || 'UAE (Pending verification)',
        email: (mergedFields.email || 'pending-review@company.ae').toLowerCase(),
        phone: mergedFields.phone || '+971000000000',
        vat_registered: Boolean(mergedFields.trn),
        ct_registered: Boolean(mergedFields.corporateTaxTrn),
        entry_history: [
          {
            action: 'AI_CREATED',
            changedBy: params.admin.email,
            changedAt: new Date().toISOString(),
            summary: 'Automatically created from AI document extraction',
          },
        ],
      })
      .select('*')
      .single();
    assertNoDbError(compCreateErr, 'Auto-create company from AI extraction');
    companyRow = createdComp;
    pushStep('data-entry', 'completed', `Auto-created company record "${createdComp.name}" (${createdComp.company_code}).`);
  }

  // 2. Store every uploaded document in Supabase Storage (or local) + company_documents
  for (const f of params.files) {
    const stored = await storeFileReference(f.path, f.originalname, f.size, {
      kind: 'documents',
      companyId: companyRow?.id,
      contentType: f.mimetype,
    });

    let docId: string | null = null;
    let isDuplicate = false;

    if (companyRow) {
      const { data: dupDocs } = await supabase
        .from('company_documents')
        .select('id')
        .eq('company_id', companyRow.id)
        .eq('title', f.originalname)
        .is('deleted_at', null);

      isDuplicate = Boolean(dupDocs && dupDocs.length > 0);
      if (isDuplicate) {
        inconsistencies.push(`Duplicate document detected for ${companyRow.name}: "${f.originalname}".`);
      }

      const expDate = f.extracted.detectedFields.expiryDate ? new Date(f.extracted.detectedFields.expiryDate) : null;
      const expiryStatus = computeExpiryStatus(expDate);

      const { data: docRow, error: docErr } = await supabase
        .from('company_documents')
        .insert({
          company_id: companyRow.id,
          document_type: f.extracted.detectedDocumentType,
          title: f.originalname,
          document_number: f.extracted.detectedFields.tradeLicenseNumber || f.extracted.detectedFields.invoiceNumber || null,
          issue_date: f.extracted.detectedFields.issueDate || null,
          expiry_date: expDate ? expDate.toISOString().slice(0, 10) : null,
          expiry_status: expiryStatus,
          file_name: stored.fileName,
          file_path: stored.filePath,
          storage_bucket: stored.bucket || null,
          mime_type: f.mimetype,
          file_size: f.size,
          extracted_text: f.extracted.rawText.slice(0, 15000),
          extracted_fields: f.extracted.detectedFields,
          ocr_confidence: f.extracted.confidence,
        })
        .select('id')
        .single();
      assertNoDbError(docErr, 'Save AI uploaded document metadata');
      docId = docRow?.id || null;
    }

    extractedDocuments.push({
      documentId: docId,
      fileName: f.originalname,
      documentType: f.extracted.detectedDocumentType,
      extractionMethod: f.extracted.extractionMethod,
      confidence: f.extracted.confidence,
      storageDriver: stored.driver,
      storageBucket: stored.bucket,
      filePath: stored.filePath,
      detectedFields: f.extracted.detectedFields,
      rowsCount: f.extracted.rows.length,
      isDuplicate,
    });
  }

  // Portfolio-wide expiry check if no company is selected and user asks for expired documents
  if (!companyRow && modulesToRun.includes('expiry-documents')) {
    const { data: allDocs } = await supabase
      .from('company_documents')
      .select('id, title, expiry_date, status, companies(name)')
      .is('deleted_at', null);
    const expiredList = (allDocs || []).filter(
      (d) => d.status !== 'renewed' && computeExpiryStatus(d.expiry_date ? new Date(d.expiry_date) : null) === 'expired'
    );
    const expiringSoon = (allDocs || []).filter((d) => {
      if (d.status === 'renewed') return false;
      const st = computeExpiryStatus(d.expiry_date ? new Date(d.expiry_date) : null);
      return st === 'expiring_30' || st === 'expiring_60' || st === 'expiring_90';
    });
    computedFigures.portfolioExpirySummary = {
      totalDocuments: (allDocs || []).length,
      expiredCount: expiredList.length,
      expiringWithin90DaysCount: expiringSoon.length,
      expiredTitles: expiredList.map((d) => d.title),
    };
    pushStep(
      'expiry-documents',
      'completed',
      `Scanned ${(allDocs || []).length} portfolio documents: ${expiredList.length} expired, ${expiringSoon.length} expiring within 90 days.`
    );
  }

  if (!companyRow) {
    if (modulesToRun.some((m) => m !== 'expiry-documents')) {
      missingFields.push('Target UAE Company (select an existing company or upload a document containing Company Name / Trade License / TRN)');
      pushStep(
        params.primaryModule,
        'skipped',
        'No company selected or detected from attachments. Select a company or attach a trade license / certificate to run company-level workflows.'
      );
    }
    return {
      company: null,
      executedModules: modulesToRun,
      timeline,
      completedTasks,
      failedTasks,
      missingFields,
      inconsistencies,
      extractedDocuments,
      generatedDocuments,
      approvalsCreated,
      computedFigures,
    };
  }

  // Resolve the currently approved & active UAE tax rule version from Supabase (never unapproved drafts)
  const activeRule = await resolveApprovedTaxRules();

  // 3. Execute planned modules for resolved company
  let activeCompany: Record<string, any> = companyRow;
  for (const mod of modulesToRun) {
    try {
      if (mod === 'data-entry') {
        const updates: Record<string, unknown> = {};
        if (!activeCompany.trn && mergedFields.trn) updates.trn = mergedFields.trn;
        if (!activeCompany.corporate_tax_trn && mergedFields.corporateTaxTrn) updates.corporate_tax_trn = mergedFields.corporateTaxTrn;
        if (!activeCompany.trade_license_expiry && mergedFields.expiryDate) updates.trade_license_expiry = mergedFields.expiryDate;
        if (mergedFields.trn && !activeCompany.vat_registered) updates.vat_registered = true;

        if (Object.keys(updates).length > 0) {
          const updRes = await supabase
            .from('companies')
            .update(updates)
            .eq('id', activeCompany.id)
            .select('*')
            .single();
          if (updRes.data) activeCompany = updRes.data;
        }

        // Import financial records from non-bank-statement files or general ledger files
        let importedLedgerCount = 0;
        for (const f of params.files) {
          if (f.extracted.detectedDocumentType === 'bank_statement') continue;
          if (f.extracted.parsedTransactions.length === 0) continue;
          const rowsToInsert = f.extracted.parsedTransactions.slice(0, 100).map((tx) => ({
            company_id: activeCompany!.id,
            record_number: generateCode('FIN'),
            type: tx.type,
            category: tx.category || 'AI Extracted',
            description: tx.description,
            reference_number: tx.reference || null,
            transaction_date: tx.date,
            amount_aed: tx.amountAED,
            vat_rate: tx.vatRate,
            vat_amount_aed: tx.vatAmountAED ?? Number(((tx.amountAED * tx.vatRate) / 100).toFixed(2)),
            total_amount_aed: Number((tx.amountAED + (tx.vatAmountAED ?? (tx.amountAED * tx.vatRate) / 100)).toFixed(2)),
            source_file_name: f.originalname,
            entry_history: [
              {
                action: 'AI_EXTRACTED',
                changedBy: params.admin.email,
                changedAt: new Date().toISOString(),
                summary: `Extracted from ${f.originalname}`,
              },
            ],
          }));
          if (rowsToInsert.length > 0) {
            const { data: insFin } = await supabase.from('financial_records').insert(rowsToInsert).select('id');
            importedLedgerCount += (insFin || []).length;
          }
        }

        pushStep(
          'data-entry',
          'completed',
          `Company "${activeCompany.name}" updated; ${extractedDocuments.length} document(s) archived and ${importedLedgerCount} ledger transaction(s) recorded.`
        );
      } else if (mod === 'expiry-documents') {
        const { data: docs } = await supabase
          .from('company_documents')
          .select('*')
          .eq('company_id', activeCompany.id)
          .is('deleted_at', null);

        let expiredCount = 0;
        let expiringSoonCount = 0;
        for (const d of docs || []) {
          if (d.status === 'renewed') continue;
          const st = computeExpiryStatus(d.expiry_date ? new Date(d.expiry_date) : null);
          if (st === 'expired') expiredCount++;
          if (st === 'expiring_30' || st === 'expiring_60' || st === 'expiring_90') expiringSoonCount++;
          if (st === 'expired' || st === 'expiring_30') {
            await createNotification({
              companyId: activeCompany.id,
              module: 'expiry-documents',
              severity: st === 'expired' ? 'critical' : 'warning',
              title: `${st === 'expired' ? 'Expired' : 'Expiring Soon'}: ${d.title}`,
              message: `${activeCompany.name} document expires on ${d.expiry_date}.`,
              linkPath: '/modules/expiry-documents',
            });
          }
        }

        const expReport = await generateStructuredPdfDocument({
          companyId: activeCompany.id,
          module: 'expiry-documents',
          sourceEntityType: 'Company',
          sourceEntityId: activeCompany.id,
          documentCategory: 'expiry_report',
          title: `AI Document Expiry Report - ${activeCompany.name}`,
          metadataRows: [
            { label: 'Company', value: activeCompany.name },
            { label: 'Documents Scanned', value: String((docs || []).length) },
            { label: 'Expired', value: String(expiredCount) },
            { label: 'Expiring <= 90 Days', value: String(expiringSoonCount) },
          ],
          sections: [
            {
              heading: 'Expiry Register',
              body:
                (docs || [])
                  .map((d) => `- ${d.title} (${d.document_type}): Expiry ${d.expiry_date || 'N/A'} [${d.expiry_status}]`)
                  .join('\n') || 'No documents uploaded.',
            },
          ],
        });
        generatedDocuments.push({ id: expReport.id, title: expReport.title, category: expReport.documentCategory, module: 'expiry-documents' });
        pushStep('expiry-documents', 'completed', `Scanned ${(docs || []).length} documents (${expiredCount} expired, ${expiringSoonCount} expiring soon).`);
      } else if (mod === 'data-verification') {
        const issues: string[] = [];
        if (activeCompany.trn) {
          const trnRes = validateUAETRN(activeCompany.trn);
          if (!trnRes.valid) issues.push(`TRN validation failed: ${trnRes.reason}`);
        } else {
          missingFields.push('Company 15-digit UAE TRN');
          issues.push('Company TRN is missing.');
        }
        if (!activeCompany.trade_license_expiry) {
          missingFields.push('Trade License Expiry Date');
          issues.push('Trade License Expiry Date is missing.');
        }

        const { data: finRows } = await supabase
          .from('financial_records')
          .select('id, amount_aed, vat_rate, vat_amount_aed, vat_category')
          .eq('company_id', activeCompany.id)
          .is('deleted_at', null);

        let mathIssues = 0;
        for (const r of finRows || []) {
          const expectedVat = r.vat_category === 'standard_5' ? Number(((Number(r.amount_aed) * Number(r.vat_rate)) / 100).toFixed(2)) : 0;
          if (Math.abs(expectedVat - Number(r.vat_amount_aed)) > 0.05) mathIssues++;
        }
        if (mathIssues > 0) issues.push(`${mathIssues} financial record(s) have VAT math discrepancies.`);

        inconsistencies.push(...issues);
        const verReport = await generateStructuredPdfDocument({
          companyId: activeCompany.id,
          module: 'data-verification',
          sourceEntityType: 'Company',
          sourceEntityId: activeCompany.id,
          documentCategory: 'verification_report',
          title: `AI Data Verification Report - ${activeCompany.name}`,
          metadataRows: [
            { label: 'Company', value: activeCompany.name },
            { label: 'TRN', value: activeCompany.trn || 'Missing' },
            { label: 'Financial Records Checked', value: String((finRows || []).length) },
            { label: 'Issues Detected', value: String(issues.length) },
          ],
          sections: [{ heading: 'Verification Findings', body: issues.join('\n') || 'All mandatory verification checks passed.' }],
        });
        generatedDocuments.push({ id: verReport.id, title: verReport.title, category: verReport.documentCategory, module: 'data-verification' });
        pushStep('data-verification', 'completed', `Checked ${(finRows || []).length} ledger records; found ${issues.length} issue(s).`);
      } else if (mod === 'bank-reconciliation') {
        const stmtFiles = params.files.filter(
          (f) => f.extracted.detectedDocumentType === 'bank_statement' || f.extracted.parsedTransactions.length > 0
        );
        if (stmtFiles.length === 0) {
          pushStep('bank-reconciliation', 'skipped', 'No bank statement file with transactions was attached.');
        } else {
          const stmtFile = stmtFiles[0];
          const stored = extractedDocuments.find((d) => d.fileName === stmtFile.originalname);
          const txs = stmtFile.extracted.parsedTransactions;
          const { data: stmtRow, error: sErr } = await supabase
            .from('bank_statements')
            .insert({
              company_id: activeCompany.id,
              bank_name: 'Extracted Bank Statement',
              account_number: mergedFields.iban || 'AUTO-DETECTED',
              iban: mergedFields.iban || null,
              period_start: txs[0]?.date || new Date().toISOString().slice(0, 10),
              period_end: txs[txs.length - 1]?.date || new Date().toISOString().slice(0, 10),
              opening_balance_aed: 0,
              closing_balance_aed: 0,
              file_name: stmtFile.originalname,
              file_path: stored?.filePath || stmtFile.path,
              storage_bucket: stored?.storageBucket || null,
              file_type: stmtFile.extracted.extension,
              extraction_method: stmtFile.extracted.extractionMethod,
              transaction_count: txs.length,
              status: 'reconciling',
            })
            .select('*')
            .single();
          assertNoDbError(sErr, 'AI create bank statement');

          const { data: insertedTxs } = await supabase
            .from('bank_transactions')
            .insert(
              txs.map((tx) => ({
                company_id: activeCompany!.id,
                statement_id: stmtRow.id,
                transaction_date: tx.date,
                description: tx.description,
                reference: tx.reference || null,
                direction: tx.direction,
                amount_aed: tx.amountAED,
              }))
            )
            .select('*');

          const { data: bookRecs } = await supabase
            .from('financial_records')
            .select('*')
            .eq('company_id', activeCompany.id)
            .is('deleted_at', null);

          let matched = 0;
          let unmatched = 0;
          const usedBook = new Set<string>();
          for (const btx of insertedTxs || []) {
            const expType = btx.direction === 'credit' ? 'income' : 'expense';
            const found = (bookRecs || []).find(
              (r) => !usedBook.has(r.id) && r.type === expType && Math.abs(Number(r.total_amount_aed) - Number(btx.amount_aed)) <= 0.05
            );
            if (found) {
              usedBook.add(found.id);
              await supabase.from('bank_transactions').update({ match_status: 'matched', matched_financial_record_id: found.id }).eq('id', btx.id);
              matched++;
            } else {
              unmatched++;
            }
          }

          const { data: recRow } = await supabase
            .from('reconciliations')
            .insert({
              company_id: activeCompany.id,
              statement_id: stmtRow.id,
              reconciliation_number: generateCode('REC'),
              total_bank_transactions: (insertedTxs || []).length,
              matched_count: matched,
              unmatched_count: unmatched,
              status: 'pending_approval',
            })
            .select('*')
            .single();

          const recReport = await generateStructuredPdfDocument({
            companyId: activeCompany.id,
            module: 'bank-reconciliation',
            sourceEntityType: 'Reconciliation',
            sourceEntityId: recRow.id,
            documentCategory: 'reconciliation_report',
            title: `AI Bank Reconciliation Report - ${recRow.reconciliation_number}`,
            metadataRows: [
              { label: 'Statement File', value: stmtFile.originalname },
              { label: 'Total Transactions', value: String((insertedTxs || []).length) },
              { label: 'Matched', value: String(matched) },
              { label: 'Unmatched', value: String(unmatched) },
            ],
            sections: [{ heading: 'Automated Matching Result', body: `Matched ${matched} and flagged ${unmatched} unmatched transaction(s).` }],
          });
          await supabase.from('reconciliations').update({ report_document_id: recReport.id }).eq('id', recRow.id);
          generatedDocuments.push({ id: recReport.id, title: recReport.title, category: recReport.documentCategory, module: 'bank-reconciliation' });

          const app = await createApprovalRequest({
            companyId: activeCompany.id,
            module: 'bank-reconciliation',
            entityType: 'Reconciliation',
            entityId: recRow.id,
            actionType: 'APPROVE_RECONCILIATION',
            title: `Bank Reconciliation ${recRow.reconciliation_number}`,
            summary: `Matched ${matched}/${(insertedTxs || []).length} transactions from ${stmtFile.originalname}.`,
            requestedBy: `AI Agent (${params.admin.email})`,
          });
          approvalsCreated.push({ id: app.id, title: app.title, module: 'bank-reconciliation', status: app.status });
          pushStep('bank-reconciliation', 'needs_approval', `Parsed ${(insertedTxs || []).length} transactions (${matched} matched, ${unmatched} unmatched).`);
        }
      } else if (mod === 'invoice-creation') {
        const amt = params.files.flatMap((f) => f.extracted.detectedFields.amountsAED)[0] || 1000;
        const vatPercent = Number((activeRule.vat.standardRate * 100).toFixed(2));
        const vat = Number((amt * activeRule.vat.standardRate).toFixed(2));
        const grand = Number((amt + vat).toFixed(2));
        const invNum = generateCode('INV');
        const today = new Date().toISOString().slice(0, 10);
        const due = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

        const { data: invRow, error: invErr } = await supabase
          .from('invoices')
          .insert({
            company_id: activeCompany.id,
            invoice_number: invNum,
            issue_date: today,
            due_date: due,
            supplier_name: activeCompany.name,
            supplier_trn: activeCompany.trn || null,
            supplier_address: activeCompany.address,
            customer_name: 'Client (Review Required)',
            customer_address: 'UAE',
            subtotal_aed: amt,
            discount_total_aed: 0,
            taxable_amount_aed: amt,
            vat_total_aed: vat,
            grand_total_aed: grand,
            rule_version: activeRule.version,
            status: 'pending_approval',
            notes: `AI Drafted from instruction: ${params.instruction}`,
            history: [{ status: 'pending_approval', changedBy: `AI Agent (${params.admin.email})`, changedAt: new Date().toISOString() }],
          })
          .select('*')
          .single();
        assertNoDbError(invErr, 'AI create draft invoice');

        await supabase.from('invoice_items').insert({
          invoice_id: invRow.id,
          line_order: 1,
          description: 'Professional Services (AI Draft)',
          quantity: 1,
          unit_price_aed: amt,
          discount_aed: 0,
          vat_rate: vatPercent,
          taxable_amount_aed: amt,
          vat_amount_aed: vat,
          line_total_aed: grand,
        });

        const pdf = await generateTaxInvoicePdf({
          _id: invRow.id,
          id: invRow.id,
          companyId: activeCompany.id,
          invoiceNumber: invNum,
          issueDate: today,
          dueDate: due,
          supplierName: activeCompany.name,
          supplierTrn: activeCompany.trn || undefined,
          supplierAddress: activeCompany.address,
          customerName: 'Client (Review Required)',
          customerAddress: 'UAE',
          items: [{ description: 'Professional Services (AI Draft)', quantity: 1, unitPriceAED: amt, discountAED: 0, vatRate: vatPercent, taxableAmountAED: amt, vatAmountAED: vat, lineTotalAED: grand }],
          subtotalAED: amt,
          discountTotalAED: 0,
          taxableAmountAED: amt,
          vatTotalAED: vat,
          grandTotalAED: grand,
          currency: 'AED',
          ruleVersion: activeRule.version,
          status: 'pending_approval',
        });
        await supabase.from('invoices').update({ pdf_document_id: pdf.id }).eq('id', invRow.id);
        generatedDocuments.push({ id: pdf.id, title: pdf.title, category: pdf.documentCategory, module: 'invoice-creation' });

        const app = await createApprovalRequest({
          companyId: activeCompany.id,
          module: 'invoice-creation',
          entityType: 'Invoice',
          entityId: invRow.id,
          actionType: 'APPROVE_TAX_INVOICE',
          title: `AI Draft Invoice ${invNum}`,
          summary: `Total: ${grand.toFixed(2)} AED (incl. ${vatPercent}% VAT • ${activeRule.version}). Requires Admin approval before issue.`,
          requestedBy: `AI Agent (${params.admin.email})`,
        });
        approvalsCreated.push({ id: app.id, title: app.title, module: 'invoice-creation', status: app.status });
        pushStep('invoice-creation', 'needs_approval', `Drafted UAE Tax Invoice ${invNum} (${grand.toFixed(2)} AED) pending Admin approval.`);
      } else if (mod === 'vat-declaration' || mod === 'vat-registration') {
        const { data: finRows } = await supabase
          .from('financial_records')
          .select('amount_aed')
          .eq('company_id', activeCompany.id)
          .eq('type', 'income')
          .is('deleted_at', null);
        const turnover = (finRows || []).reduce((s, r) => s + Number(r.amount_aed || 0), 0);
        const elig = evaluateVATEligibility({
          trailing12MonthsTaxableTurnoverAED: turnover,
          expectedNext30DaysTaxableTurnoverAED: 0,
          ruleVersion: activeRule.version,
        });
        computedFigures.vatEligibility = elig;

        if (mod === 'vat-declaration') {
          const declNum = generateCode('VATD');
          const content = `UAE VAT REGISTRATION DECLARATION\nEntity: ${activeCompany.name}\nTurnover: ${turnover.toFixed(2)} AED\nEligibility: ${elig.eligibility}\n${elig.rationale}`;
          const { data: declRow } = await supabase
            .from('vat_declarations')
            .insert({
              company_id: activeCompany.id,
              declaration_number: declNum,
              tax_period: '2026-Q1',
              trailing_12m_taxable_turnover_aed: turnover,
              expected_next_30d_taxable_turnover_aed: 0,
              eligibility_result: elig.eligibility,
              eligibility_rationale: elig.rationale,
              rule_version: elig.ruleVersion,
              declaration_content: content,
              status: 'pending_approval',
            })
            .select('*')
            .single();
          const pdf = await generateStructuredPdfDocument({
            companyId: activeCompany.id,
            module: 'vat-declaration',
            sourceEntityType: 'VATDeclaration',
            sourceEntityId: declRow.id,
            documentCategory: 'vat_declaration_pdf',
            title: `VAT Registration Declaration - ${declNum}`,
            metadataRows: [
              { label: 'Company', value: activeCompany.name },
              { label: 'Eligibility', value: elig.eligibility },
              { label: 'Turnover', value: `${turnover.toFixed(2)} AED` },
            ],
            sections: [{ heading: 'Declaration', body: content }],
          });
          await supabase.from('vat_declarations').update({ pdf_document_id: pdf.id }).eq('id', declRow.id);
          generatedDocuments.push({ id: pdf.id, title: pdf.title, category: pdf.documentCategory, module: 'vat-declaration' });
          const app = await createApprovalRequest({
            companyId: activeCompany.id,
            module: 'vat-declaration',
            entityType: 'VATDeclaration',
            entityId: declRow.id,
            actionType: 'APPROVE_VAT_DECLARATION',
            title: `VAT Declaration ${declNum}`,
            summary: `Eligibility: ${elig.eligibility} (${turnover.toFixed(2)} AED)`,
            requestedBy: `AI Agent (${params.admin.email})`,
          });
          approvalsCreated.push({ id: app.id, title: app.title, module: 'vat-declaration', status: app.status });
          pushStep('vat-declaration', 'needs_approval', `Prepared VAT declaration ${declNum} (${elig.eligibility}) pending Admin approval.`);
        } else {
          const caseNum = generateCode('VATR');
          const { data: vatCase } = await supabase
            .from('vat_registrations')
            .insert({
              company_id: activeCompany.id,
              case_number: caseNum,
              business_details: {
                legalName: activeCompany.name,
                tradeLicenseNumber: activeCompany.trade_license_number,
                emirate: activeCompany.emirate,
                businessActivities: activeCompany.business_activity || 'Consultancy & Trading',
                authorizedSignatory: params.admin.name,
                iban: mergedFields.iban,
              },
              rule_version: activeRule.version,
              status: 'pending_approval',
            })
            .select('*')
            .single();
          const app = await createApprovalRequest({
            companyId: activeCompany.id,
            module: 'vat-registration',
            entityType: 'VATRegistration',
            entityId: vatCase.id,
            actionType: 'APPROVE_VAT_REGISTRATION_SUBMISSION',
            title: `VAT Registration ${caseNum}`,
            summary: `Prepared for ${activeCompany.name}`,
            requestedBy: `AI Agent (${params.admin.email})`,
          });
          approvalsCreated.push({ id: app.id, title: app.title, module: 'vat-registration', status: app.status });
          pushStep('vat-registration', 'needs_approval', `Created VAT registration case ${caseNum} pending Admin approval.`);
        }
      } else if (mod === 'vat-filing') {
        const { data: finRows } = await supabase
          .from('financial_records')
          .select('type, amount_aed, vat_amount_aed')
          .eq('company_id', activeCompany.id)
          .is('deleted_at', null);
        const sales = (finRows || []).filter((r) => r.type === 'income').reduce((s, r) => s + Number(r.amount_aed || 0), 0);
        const outVat = (finRows || []).filter((r) => r.type === 'income').reduce((s, r) => s + Number(r.vat_amount_aed || 0), 0);
        const purchases = (finRows || []).filter((r) => r.type === 'expense').reduce((s, r) => s + Number(r.amount_aed || 0), 0);
        const inVat = (finRows || []).filter((r) => r.type === 'expense').reduce((s, r) => s + Number(r.vat_amount_aed || 0), 0);
        const netVat = Number((outVat - inVat).toFixed(2));
        const revNum = generateCode('VATF');

        const { data: revRow } = await supabase
          .from('vat_filing_reviews')
          .insert({
            company_id: activeCompany.id,
            review_number: revNum,
            tax_period: '2026-Q1',
            period_start: '2026-01-01',
            period_end: '2026-03-31',
            due_date: '2026-04-28',
            rule_version: activeRule.version,
            return_data: {
              standardRatedSalesAED: sales,
              declaredOutputVatAED: outVat,
              standardRatedPurchasesAED: purchases,
              declaredInputVatAED: inVat,
              declaredNetVatAED: netVat,
            },
            accounting_computed: { salesAED: sales, outputVatAED: outVat, purchasesAED: purchases, inputVatAED: inVat, netVatAED: netVat },
            status: 'pending_approval',
          })
          .select('*')
          .single();

        const pdf = await generateStructuredPdfDocument({
          companyId: activeCompany.id,
          module: 'vat-filing',
          sourceEntityType: 'VATFilingReview',
          sourceEntityId: revRow.id,
          documentCategory: 'vat_filing_report',
          title: `AI VAT Filing Review - ${revNum}`,
          metadataRows: [
            { label: 'Company', value: activeCompany.name },
            { label: 'Output VAT', value: `${outVat.toFixed(2)} AED` },
            { label: 'Input VAT', value: `${inVat.toFixed(2)} AED` },
            { label: 'Net VAT', value: `${netVat.toFixed(2)} AED` },
          ],
          sections: [{ heading: 'Ledger Summary', body: `Sales: ${sales.toFixed(2)} AED | Purchases: ${purchases.toFixed(2)} AED | Net VAT: ${netVat.toFixed(2)} AED` }],
        });
        await supabase.from('vat_filing_reviews').update({ report_document_id: pdf.id }).eq('id', revRow.id);
        generatedDocuments.push({ id: pdf.id, title: pdf.title, category: pdf.documentCategory, module: 'vat-filing' });

        const app = await createApprovalRequest({
          companyId: activeCompany.id,
          module: 'vat-filing',
          entityType: 'VATFilingReview',
          entityId: revRow.id,
          actionType: 'APPROVE_VAT_FILING',
          title: `VAT Filing Review ${revNum}`,
          summary: `Net VAT: ${netVat.toFixed(2)} AED`,
          requestedBy: `AI Agent (${params.admin.email})`,
        });
        approvalsCreated.push({ id: app.id, title: app.title, module: 'vat-filing', status: app.status });
        computedFigures.vatFiling = { sales, outVat, purchases, inVat, netVat };
        pushStep('vat-filing', 'needs_approval', `Completed VAT filing check ${revNum} (Net VAT: ${netVat.toFixed(2)} AED).`);
      } else if (mod === 'ct-filing' || mod === 'ct-registration') {
        const { data: finRows } = await supabase
          .from('financial_records')
          .select('type, amount_aed, deductible_for_ct')
          .eq('company_id', activeCompany.id)
          .is('deleted_at', null);
        const income = (finRows || []).filter((r) => r.type === 'income').reduce((s, r) => s + Number(r.amount_aed || 0), 0);
        const expenses = (finRows || []).filter((r) => r.type === 'expense').reduce((s, r) => s + Number(r.amount_aed || 0), 0);
        const nonDed = (finRows || []).filter((r) => r.type === 'expense' && !r.deductible_for_ct).reduce((s, r) => s + Number(r.amount_aed || 0), 0);

        if (mod === 'ct-filing') {
          const ct = calculateCorporateTax({
            accountingProfitAED: income - expenses,
            annualRevenueAED: income,
            nonDeductibleAddBacksAED: nonDed,
            taxPeriodEnd: new Date().toISOString().slice(0, 10),
            ruleVersion: activeRule.version,
          });
          computedFigures.corporateTax = ct;
          const revNum = generateCode('CTF');
          const { data: ctRow } = await supabase
            .from('corporate_tax_filing_reviews')
            .insert({
              company_id: activeCompany.id,
              review_number: revNum,
              tax_period: 'FY-2025',
              period_start: '2025-01-01',
              period_end: '2025-12-31',
              filing_deadline: '2026-09-30',
              rule_version: ct.ruleVersion,
              total_income_aed: income,
              total_expenses_aed: expenses,
              accounting_profit_aed: income - expenses,
              non_deductible_expenses_aed: nonDed,
              adjusted_taxable_income_aed: ct.adjustedTaxableIncomeAED,
              zero_bracket_taxable_aed: ct.zeroBracketTaxableAED,
              standard_bracket_taxable_aed: ct.standardBracketTaxableAED,
              corporate_tax_payable_aed: ct.corporateTaxPayableAED,
              small_business_relief_applied: ct.smallBusinessReliefApplied,
              status: 'pending_approval',
            })
            .select('*')
            .single();
          const pdf = await generateStructuredPdfDocument({
            companyId: activeCompany.id,
            module: 'ct-filing',
            sourceEntityType: 'CorporateTaxFilingReview',
            sourceEntityId: ctRow.id,
            documentCategory: 'ct_filing_report',
            title: `AI Corporate Tax Review - ${revNum}`,
            metadataRows: [
              { label: 'Company', value: activeCompany.name },
              { label: 'Taxable Income', value: `${ct.adjustedTaxableIncomeAED.toFixed(2)} AED` },
              { label: 'CT Payable', value: `${ct.corporateTaxPayableAED.toFixed(2)} AED` },
            ],
            sections: [{ heading: 'Computation', body: `Income: ${income.toFixed(2)} AED | Expenses: ${expenses.toFixed(2)} AED | CT Payable: ${ct.corporateTaxPayableAED.toFixed(2)} AED` }],
          });
          await supabase.from('corporate_tax_filing_reviews').update({ report_document_id: pdf.id }).eq('id', ctRow.id);
          generatedDocuments.push({ id: pdf.id, title: pdf.title, category: pdf.documentCategory, module: 'ct-filing' });
          const app = await createApprovalRequest({
            companyId: activeCompany.id,
            module: 'ct-filing',
            entityType: 'CorporateTaxFilingReview',
            entityId: ctRow.id,
            actionType: 'APPROVE_CT_FILING',
            title: `CT Filing Review ${revNum}`,
            summary: `Tax Payable: ${ct.corporateTaxPayableAED.toFixed(2)} AED`,
            requestedBy: `AI Agent (${params.admin.email})`,
          });
          approvalsCreated.push({ id: app.id, title: app.title, module: 'ct-filing', status: app.status });
          pushStep('ct-filing', 'needs_approval', `Completed CT review ${revNum} (CT Payable: ${ct.corporateTaxPayableAED.toFixed(2)} AED).`);
        } else {
          const caseNum = generateCode('CTR');
          const { data: ctCase } = await supabase
            .from('corporate_tax_registrations')
            .insert({
              company_id: activeCompany.id,
              case_number: caseNum,
              legal_entity_type: 'LLC',
              trade_license_number: activeCompany.trade_license_number,
              annual_revenue_aed: income,
              business_activity: activeCompany.business_activity || 'UAE Commercial Operations',
              authorized_signatory: params.admin.name,
              rule_version: activeRule.version,
              status: 'pending_approval',
            })
            .select('*')
            .single();
          const app = await createApprovalRequest({
            companyId: activeCompany.id,
            module: 'ct-registration',
            entityType: 'CorporateTaxRegistration',
            entityId: ctCase.id,
            actionType: 'APPROVE_CT_REGISTRATION',
            title: `CT Registration ${caseNum}`,
            summary: `Prepared for ${activeCompany.name}`,
            requestedBy: `AI Agent (${params.admin.email})`,
          });
          approvalsCreated.push({ id: app.id, title: app.title, module: 'ct-registration', status: app.status });
          pushStep('ct-registration', 'needs_approval', `Prepared CT registration case ${caseNum} pending Admin approval.`);
        }
      } else if (mod === 'compliance') {
        const cmpCode = generateCode('CMP');
        await supabase.from('compliance_records').insert({
          company_id: activeCompany.id,
          compliance_code: cmpCode,
          trade_license_renewal_date: activeCompany.trade_license_expiry || null,
          checklist: [
            { item: 'Verify Trade License Renewal', category: 'TradeLicense', completed: Boolean(activeCompany.trade_license_expiry) },
            { item: 'Review VAT Return & Reconciliation', category: 'VAT', completed: false },
            { item: 'Review Corporate Tax Filing Deadline', category: 'CT', completed: false },
          ],
          overall_score_percent: activeCompany.trade_license_expiry ? 33 : 0,
        });

        const taskDue = activeCompany.trade_license_expiry || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
        await supabase.from('compliance_tasks').insert([
          {
            company_id: activeCompany.id,
            title: `Trade License & Regulatory Review — ${activeCompany.name}`,
            category: 'TradeLicense',
            due_date: taskDue,
            priority: 'high',
            status: 'pending',
          },
          {
            company_id: activeCompany.id,
            title: `Quarterly VAT Compliance Check — ${activeCompany.name}`,
            category: 'VAT',
            due_date: new Date(Date.now() + 28 * 86400000).toISOString().slice(0, 10),
            priority: 'medium',
            status: 'pending',
          },
        ]);

        const pdf = await generateStructuredPdfDocument({
          companyId: activeCompany.id,
          module: 'compliance',
          sourceEntityType: 'Company',
          sourceEntityId: activeCompany.id,
          documentCategory: 'compliance_report',
          title: `AI Compliance Schedule & Report - ${activeCompany.name}`,
          metadataRows: [
            { label: 'Company', value: activeCompany.name },
            { label: 'Compliance Code', value: cmpCode },
            { label: 'Tasks Scheduled', value: '2' },
          ],
          sections: [{ heading: 'Scheduled Compliance Tasks', body: `1. Trade License Review (Due: ${taskDue})\n2. Quarterly VAT Compliance Check` }],
        });
        generatedDocuments.push({ id: pdf.id, title: pdf.title, category: pdf.documentCategory, module: 'compliance' });
        pushStep('compliance', 'completed', `Created compliance record ${cmpCode}, scheduled 2 tasks, and generated Compliance Report PDF.`);
      } else if (mod === 'fta-reconsideration') {
        const ref = mergedFields.ftaDecisionReference || 'FTA-REF-PENDING-REVIEW';
        const penalty = mergedFields.penaltyAmountAED ?? 0;
        const letterNum = generateCode('FTA');

        let draft = `To: Federal Tax Authority (FTA) - UAE\nSubject: Request for Tax Reconsideration — Ref: ${ref}\n\nTaxpayer: ${activeCompany.name}\nTRN: ${activeCompany.trn || 'N/A'}\nDisputed Amount: ${penalty.toFixed(2)} AED\n\nReason:\n${params.instruction}\n\nPrepared for Administrator review and authorized signature.`;

        if (getAIStatus().configured) {
          const llm = await callConfiguredLLM({
            systemPrompt: 'Draft a formal UAE FTA Tax Reconsideration Letter based strictly on provided facts. Never invent facts or signatures.',
            userPrompt: JSON.stringify({ company: activeCompany.name, trn: activeCompany.trn, ref, penalty, instruction: params.instruction }),
          });
          if (llm.executionMode === 'llm' && llm.text) draft = llm.text;
        }

        const { data: letterRow } = await supabase
          .from('fta_reconsideration_letters')
          .insert({
            company_id: activeCompany.id,
            letter_number: letterNum,
            fta_decision_reference: ref,
            fta_decision_date: new Date().toISOString().slice(0, 10),
            penalty_amount_aed: penalty,
            reason_for_reconsideration: params.instruction,
            draft_content: draft,
            generated_by_ai: getAIStatus().configured,
            status: 'pending_approval',
          })
          .select('*')
          .single();

        const pdf = await generateStructuredPdfDocument({
          companyId: activeCompany.id,
          module: 'fta-reconsideration',
          sourceEntityType: 'FTAReconsideration',
          sourceEntityId: letterRow.id,
          documentCategory: 'fta_reconsideration_pdf',
          title: `FTA Reconsideration Letter - ${letterNum}`,
          metadataRows: [
            { label: 'Company', value: activeCompany.name },
            { label: 'Decision Ref', value: ref },
            { label: 'Disputed Amount', value: `${penalty.toFixed(2)} AED` },
          ],
          sections: [{ heading: 'Formal Reconsideration Letter', body: draft }],
        });
        await supabase.from('fta_reconsideration_letters').update({ pdf_document_id: pdf.id }).eq('id', letterRow.id);
        generatedDocuments.push({ id: pdf.id, title: pdf.title, category: pdf.documentCategory, module: 'fta-reconsideration' });

        const app = await createApprovalRequest({
          companyId: activeCompany.id,
          module: 'fta-reconsideration',
          entityType: 'FTAReconsideration',
          entityId: letterRow.id,
          actionType: 'APPROVE_FTA_RECONSIDERATION',
          title: `FTA Reconsideration ${letterNum}`,
          summary: `Decision ${ref} | Disputed: ${penalty.toFixed(2)} AED`,
          requestedBy: `AI Agent (${params.admin.email})`,
        });
        approvalsCreated.push({ id: app.id, title: app.title, module: 'fta-reconsideration', status: app.status });
        pushStep('fta-reconsideration', 'needs_approval', `Drafted FTA reconsideration letter ${letterNum} pending Admin approval.`);
      } else if (mod === 'deregistration' || mod === 'deregistration-declaration') {
        const taxType = params.instruction.toLowerCase().includes('corporate') || params.instruction.toLowerCase().includes('ct') ? 'CorporateTax' : 'VAT';
        if (mod === 'deregistration') {
          const rules = activeRule;
          const caseNum = generateCode('DER');
          const { data: deregRow } = await supabase
            .from('deregistrations')
            .insert({
              company_id: activeCompany.id,
              case_number: caseNum,
              tax_type: taxType,
              reason: params.instruction,
              cessation_or_threshold_date: new Date().toISOString().slice(0, 10),
              eligible_for_deregistration: true,
              eligibility_notes: `Prepared under ${rules.version} subject to Admin verification of zero outstanding returns.`,
              rule_version: rules.version,
              status: 'pending_approval',
            })
            .select('*')
            .single();
          const app = await createApprovalRequest({
            companyId: activeCompany.id,
            module: 'deregistration',
            entityType: 'Deregistration',
            entityId: deregRow.id,
            actionType: 'APPROVE_DEREGISTRATION',
            title: `${taxType} Deregistration ${caseNum}`,
            summary: `Prepared for ${activeCompany.name}`,
            requestedBy: `AI Agent (${params.admin.email})`,
          });
          approvalsCreated.push({ id: app.id, title: app.title, module: 'deregistration', status: app.status });
          pushStep('deregistration', 'needs_approval', `Prepared ${taxType} deregistration case ${caseNum} pending Admin approval.`);
        } else {
          const declNum = generateCode('DERD');
          const content = `OFFICIAL ${taxType.toUpperCase()} DEREGISTRATION DECLARATION\nCompany: ${activeCompany.name}\nReason: ${params.instruction}\nSubject to Administrator approval prior to finalization.`;
          const { data: declRow } = await supabase
            .from('deregistration_declarations')
            .insert({
              company_id: activeCompany.id,
              declaration_number: declNum,
              tax_type: taxType,
              reason: params.instruction,
              effective_date: new Date().toISOString().slice(0, 10),
              declaration_content: content,
              status: 'pending_approval',
            })
            .select('*')
            .single();
          const pdf = await generateStructuredPdfDocument({
            companyId: activeCompany.id,
            module: 'deregistration-declaration',
            sourceEntityType: 'DeregistrationDeclaration',
            sourceEntityId: declRow.id,
            documentCategory: 'deregistration_declaration_pdf',
            title: `Deregistration Declaration - ${declNum}`,
            metadataRows: [{ label: 'Company', value: activeCompany.name }, { label: 'Tax Type', value: taxType }],
            sections: [{ heading: 'Declaration', body: content }],
          });
          await supabase.from('deregistration_declarations').update({ pdf_document_id: pdf.id }).eq('id', declRow.id);
          generatedDocuments.push({ id: pdf.id, title: pdf.title, category: pdf.documentCategory, module: 'deregistration-declaration' });
          const app = await createApprovalRequest({
            companyId: activeCompany.id,
            module: 'deregistration-declaration',
            entityType: 'DeregistrationDeclaration',
            entityId: declRow.id,
            actionType: 'APPROVE_DEREGISTRATION_DECLARATION',
            title: `Deregistration Declaration ${declNum}`,
            summary: `${taxType} declaration for ${activeCompany.name}`,
            requestedBy: `AI Agent (${params.admin.email})`,
          });
          approvalsCreated.push({ id: app.id, title: app.title, module: 'deregistration-declaration', status: app.status });
          pushStep('deregistration-declaration', 'needs_approval', `Drafted deregistration declaration ${declNum} pending Admin approval.`);
        }
      } else if (mod === 'stamp-sign') {
        const [{ count: stampsCount }, { count: sigsCount }, { count: docsCount }] = await Promise.all([
          supabase.from('company_stamps').select('id', { count: 'exact', head: true }).eq('company_id', activeCompany.id).is('deleted_at', null),
          supabase.from('company_signatures').select('id', { count: 'exact', head: true }).eq('company_id', activeCompany.id).is('deleted_at', null),
          supabase.from('generated_documents').select('id', { count: 'exact', head: true }).eq('company_id', activeCompany.id).is('deleted_at', null),
        ]);
        pushStep(
          'stamp-sign',
          'needs_approval',
          `Found ${stampsCount || 0} authorized stamp(s), ${sigsCount || 0} signature(s), and ${docsCount || 0} PDF(s). Open Create Stamp & Sign to authorize final placement.`
        );
      }
    } catch (err) {
      pushStep(mod, 'failed', err instanceof Error ? err.message : 'Module execution failed');
    }
  }

  await recordAudit({
    actorId: params.admin.id,
    actorEmail: params.admin.email,
    companyId: activeCompany.id,
    module: 'ai-agent',
    action: 'AI_WORKFLOW_ORCHESTRATION',
    entityType: 'Company',
    entityId: activeCompany.id,
    details: { executedModules: modulesToRun, filesProcessed: params.files.length, generatedCount: generatedDocuments.length },
  });

  return {
    company: mapCompany(activeCompany),
    executedModules: modulesToRun,
    timeline,
    completedTasks,
    failedTasks,
    missingFields: Array.from(new Set(missingFields)),
    inconsistencies: Array.from(new Set(inconsistencies)),
    extractedDocuments,
    generatedDocuments,
    approvalsCreated,
    computedFigures,
  };
}
