import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapCompany, mapFinancialRecord } from '../db/mappers';
import { validateUAETRN } from '../config/uaeTaxRules';
import { resolveApprovedTaxRules } from '../services/taxRuleService';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { recordAudit } from '../services/auditService';
import { callConfiguredLLM, getAIStatus } from '../ai/llmProvider';

const router = createAsyncRouter();

const statusSchema = z.object({
  status: z.enum(['verified', 'rejected', 'pending_review']),
  notes: z.string().optional(),
});

router.post('/verify/:companyId', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: compRow, error: compErr } = await supabase
    .from('companies')
    .select('*')
    .eq('id', req.params.companyId)
    .is('deleted_at', null)
    .maybeSingle();

  assertNoDbError(compErr, 'Fetch company');
  if (!compRow) throw new AppError('Company not found', 404);
  const company = mapCompany(compRow);

  const [recRes, docsRes, sameTrnRes, sameLicRes] = await Promise.all([
    supabase
      .from('financial_records')
      .select('*')
      .eq('company_id', company.id)
      .is('deleted_at', null)
      .order('transaction_date', { ascending: false }),
    supabase.from('company_documents').select('*').eq('company_id', company.id).is('deleted_at', null),
    company.trn
      ? supabase.from('companies').select('id').eq('trn', company.trn).neq('id', company.id).is('deleted_at', null)
      : Promise.resolve({ data: [], error: null }),
    supabase
      .from('companies')
      .select('id')
      .eq('trade_license_number', company.tradeLicenseNumber)
      .neq('id', company.id)
      .is('deleted_at', null),
  ]);

  assertNoDbError(recRes.error, 'Fetch financial records');
  assertNoDbError(docsRes.error, 'Fetch company documents');

  const records = recRes.data || [];
  const docs = docsRes.data || [];
  const sameTrnCompanies = sameTrnRes.data || [];
  const sameLicenseCompanies = sameLicRes.data || [];

  const approvedRules = await resolveApprovedTaxRules();
  const issues: Array<{ severity: 'high' | 'medium' | 'low'; category: string; message: string }> = [];

  if (company.vatRegistered || company.trn) {
    const trnCheck = validateUAETRN(company.trn, approvedRules.version);
    if (!trnCheck.valid) {
      issues.push({ severity: 'high', category: 'TRN_VALIDATION', message: trnCheck.reason || 'Invalid UAE TRN' });
    }
  } else {
    issues.push({ severity: 'low', category: 'MISSING_FIELD', message: 'Company TRN is not entered (optional only if below VAT threshold).' });
  }

  if (!company.tradeLicenseNumber) issues.push({ severity: 'high', category: 'MISSING_FIELD', message: 'Trade License Number is missing.' });
  if (!company.tradeLicenseExpiry) issues.push({ severity: 'medium', category: 'MISSING_FIELD', message: 'Trade License Expiry Date is missing.' });
  if (!company.address) issues.push({ severity: 'medium', category: 'MISSING_FIELD', message: 'Company physical address is missing.' });

  if (sameTrnCompanies.length > 0) {
    issues.push({ severity: 'high', category: 'DUPLICATE_COMPANY', message: `Duplicate TRN found on ${sameTrnCompanies.length} other company record(s).` });
  }
  if (sameLicenseCompanies.length > 0) {
    issues.push({ severity: 'high', category: 'DUPLICATE_COMPANY', message: `Duplicate Trade License Number found on ${sameLicenseCompanies.length} other company record(s).` });
  }

  for (const doc of docs) {
    const fields = doc.extracted_fields as Record<string, unknown> | null;
    if (fields?.trn && company.trn && String(fields.trn) !== company.trn) {
      issues.push({
        severity: 'high',
        category: 'DOCUMENT_MISMATCH',
        message: `Document "${doc.title}" extracted TRN (${fields.trn}) differs from entered TRN (${company.trn}).`,
      });
    }
    if (fields?.tradeLicenseNumber && company.tradeLicenseNumber && String(fields.tradeLicenseNumber) !== company.tradeLicenseNumber) {
      issues.push({
        severity: 'medium',
        category: 'DOCUMENT_MISMATCH',
        message: `Document "${doc.title}" license (${fields.tradeLicenseNumber}) differs from entered license (${company.tradeLicenseNumber}).`,
      });
    }
  }

  const seenKeys = new Map<string, number>();
  const amounts = records.map((r) => Number(r.amount_aed)).filter((a) => a > 0);
  const avgAmount = amounts.length > 0 ? amounts.reduce((s, a) => s + a, 0) / amounts.length : 0;

  let duplicateRecordCount = 0;
  let anomalyCount = 0;
  const today = new Date();

  for (const rec of records) {
    const flags: string[] = [];
    const txDateStr = String(rec.transaction_date).slice(0, 10);
    const key = `${txDateStr}|${rec.type}|${Number(rec.amount_aed)}|${String(rec.description).toLowerCase()}`;
    const count = (seenKeys.get(key) || 0) + 1;
    seenKeys.set(key, count);
    if (count > 1) {
      flags.push('Potential duplicate financial entry');
      duplicateRecordCount++;
    }

    const amt = Number(rec.amount_aed);
    const rate = Number(rec.vat_rate);
    const recVat = Number(rec.vat_amount_aed);
    const expectedVat = rec.vat_category === 'standard_5' ? Number(((amt * rate) / 100).toFixed(2)) : 0;
    if (Math.abs(expectedVat - recVat) > 0.05) {
      flags.push(`VAT calculation mismatch (expected ${expectedVat} AED, recorded ${recVat} AED)`);
      anomalyCount++;
    }

    if (avgAmount > 0 && amt > avgAmount * 3.5 && records.length >= 4) {
      flags.push(`Statistical outlier amount (>3.5x portfolio average of ${avgAmount.toFixed(2)} AED)`);
      anomalyCount++;
    }

    if (new Date(rec.transaction_date) > today) {
      flags.push('Future-dated transaction detected');
      anomalyCount++;
    }

    await supabase.from('financial_records').update({ anomaly_flags: flags }).eq('id', rec.id);
  }

  if (duplicateRecordCount > 0) {
    issues.push({ severity: 'high', category: 'DUPLICATE_RECORDS', message: `${duplicateRecordCount} potential duplicate financial transaction(s) detected.` });
  }
  if (anomalyCount > 0) {
    issues.push({ severity: 'medium', category: 'AI_ANOMALY', message: `${anomalyCount} financial anomaly flag(s) detected across records.` });
  }

  const aiStatus = getAIStatus();
  let aiNarrative = 'Deterministic verification checks completed.';
  if (aiStatus.configured) {
    const llm = await callConfiguredLLM({
      systemPrompt: 'Summarize UAE accounting verification anomalies concisely for an administrator review report.',
      userPrompt: JSON.stringify({ companyName: company.name, trn: company.trn, issues, recordCount: records.length }),
    });
    if (llm.executionMode === 'llm' && llm.text) aiNarrative = llm.text;
  }

  const reportDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'data-verification',
    sourceEntityType: 'Company',
    sourceEntityId: company.id,
    documentCategory: 'verification_report',
    title: `Data Verification Report - ${company.name}`,
    subtitle: `TRN: ${company.trn || 'Not Provided'} | Trade License: ${company.tradeLicenseNumber}`,
    metadataRows: [
      { label: 'Company', value: company.name },
      { label: 'Verification Status', value: company.verificationStatus },
      { label: 'Records Checked', value: String(records.length) },
      { label: 'Documents Checked', value: String(docs.length) },
      { label: 'Total Issues Found', value: String(issues.length) },
    ],
    sections: [
      {
        heading: 'Identified Findings',
        body: issues.length > 0 ? issues.map((i, idx) => `${idx + 1}. [${i.severity.toUpperCase()}] ${i.category}: ${i.message}`).join('\n') : 'No verification issues detected.',
      },
      {
        heading: 'AI & Compliance Assessment',
        body: aiNarrative,
      },
    ],
  });

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: company.id,
    module: 'data-verification',
    action: 'RUN_VERIFICATION',
    entityType: 'Company',
    entityId: company.id,
    details: { issuesCount: issues.length, reportDocumentId: reportDoc.id },
    ipAddress: req.ip,
  });

  res.json({
    company,
    summary: {
      recordsChecked: records.length,
      documentsChecked: docs.length,
      duplicateRecordCount,
      anomalyCount,
      issuesCount: issues.length,
    },
    issues,
    aiNarrative,
    reportDocumentId: reportDoc.id,
  });
});

router.patch('/company/:companyId/status', validateBody(statusSchema), async (req: AuthRequest, res: Response) => {
  const { status, notes } = req.body as z.infer<typeof statusSchema>;
  const supabase = getSupabaseAdmin();
  const { data: existing, error: fetchErr } = await supabase
    .from('companies')
    .select('*')
    .eq('id', req.params.companyId)
    .is('deleted_at', null)
    .maybeSingle();

  assertNoDbError(fetchErr, 'Fetch company');
  if (!existing) throw new AppError('Company not found', 404);

  const history = Array.isArray(existing.entry_history) ? [...existing.entry_history] : [];
  history.push({
    action: `VERIFICATION_${status.toUpperCase()}`,
    changedBy: req.admin!.email,
    changedAt: new Date().toISOString(),
    summary: notes || `Marked as ${status}`,
  });

  const { data: updated, error: updErr } = await supabase
    .from('companies')
    .update({
      verification_status: status,
      verification_notes: notes || null,
      entry_history: history,
    })
    .eq('id', req.params.companyId)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Update company verification status');

  const company = mapCompany(updated);

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: company.id,
    module: 'data-verification',
    action: 'SET_COMPANY_VERIFICATION_STATUS',
    entityType: 'Company',
    entityId: company.id,
    details: { status, notes },
    ipAddress: req.ip,
  });

  res.json({ company });
});

router.patch('/record/:recordId/status', validateBody(statusSchema), async (req: AuthRequest, res: Response) => {
  const { status } = req.body as z.infer<typeof statusSchema>;
  const supabase = getSupabaseAdmin();
  const { data: updated, error } = await supabase
    .from('financial_records')
    .update({ verification_status: status })
    .eq('id', req.params.recordId)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();

  assertNoDbError(error, 'Update financial record verification status');
  if (!updated) throw new AppError('Financial record not found', 404);
  res.json({ record: mapFinancialRecord(updated) });
});

export default router;
