import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { resolveApprovedTaxRules } from '../services/taxRuleService';
import { generateCode } from '../utils/idGenerator';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { createApprovalRequest } from '../approval/approvalService';

const router = createAsyncRouter();

const vatFilingSchema = z.object({
  companyId: z.string().min(1),
  taxPeriod: z.string().min(3),
  periodStart: z.string().min(4),
  periodEnd: z.string().min(4),
  standardRatedSalesAED: z.coerce.number().min(0),
  zeroRatedSalesAED: z.coerce.number().min(0).default(0),
  exemptSalesAED: z.coerce.number().min(0).default(0),
  declaredOutputVatAED: z.coerce.number().min(0),
  standardRatedPurchasesAED: z.coerce.number().min(0),
  declaredInputVatAED: z.coerce.number().min(0),
  notes: z.string().optional(),
});

function mapVatFiling(row: Record<string, any>) {
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    reviewNumber: row.review_number,
    taxPeriod: row.tax_period,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    dueDate: row.due_date,
    ruleVersion: row.rule_version,
    returnData: row.return_data,
    accountingComputed: row.accounting_computed,
    discrepancies: row.discrepancies || [],
    missingInvoiceReferences: row.missing_invoice_references || [],
    potentialErrors: row.potential_errors || [],
    status: row.status,
    reportDocumentId: row.report_document_id ?? undefined,
    notes: row.notes ?? undefined,
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('vat_filing_reviews')
    .select('*, companies(id, name, trn)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List VAT filing reviews');
  res.json({ reviews: (data || []).map(mapVatFiling) });
});

router.post('/', validateBody(vatFilingSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof vatFilingSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company, error: compErr } = await supabase
    .from('companies')
    .select('*')
    .eq('id', data.companyId)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(compErr, 'Lookup company');
  if (!company) throw new AppError('Company not found', 404);

  const startStr = data.periodStart.slice(0, 10);
  const endStr = data.periodEnd.slice(0, 10);
  const endDate = new Date(endStr);
  const rules = await resolveApprovedTaxRules({ asOfDate: endStr });
  const dueDate = new Date(endDate.getTime() + rules.vat.filingFrequencyDaysAfterPeriodEnd * 86400000);

  const [recRes, invRes] = await Promise.all([
    supabase
      .from('financial_records')
      .select('type, amount_aed, vat_amount_aed, reference_number')
      .eq('company_id', company.id)
      .is('deleted_at', null)
      .gte('transaction_date', startStr)
      .lte('transaction_date', endStr),
    supabase
      .from('invoices')
      .select('status, invoice_number, grand_total_aed')
      .eq('company_id', company.id)
      .is('deleted_at', null)
      .gte('issue_date', startStr)
      .lte('issue_date', endStr),
  ]);

  const records = recRes.data || [];
  const invoices = invRes.data || [];

  const salesAED = records.filter((r) => r.type === 'income').reduce((s, r) => s + Number(r.amount_aed || 0), 0);
  const outputVatAED = records.filter((r) => r.type === 'income').reduce((s, r) => s + Number(r.vat_amount_aed || 0), 0);
  const purchasesAED = records.filter((r) => r.type === 'expense').reduce((s, r) => s + Number(r.amount_aed || 0), 0);
  const inputVatAED = records.filter((r) => r.type === 'expense').reduce((s, r) => s + Number(r.vat_amount_aed || 0), 0);
  const netVatAED = Number((outputVatAED - inputVatAED).toFixed(2));
  const declaredNetVatAED = Number((data.declaredOutputVatAED - data.declaredInputVatAED).toFixed(2));

  const discrepancies: Array<{
    field: string;
    severity: 'high' | 'medium' | 'low';
    declaredValue: number;
    accountingValue: number;
    difference: number;
    description: string;
  }> = [];

  const checkDiff = (field: string, declared: number, acct: number, desc: string) => {
    const diff = Number((declared - acct).toFixed(2));
    if (Math.abs(diff) > 1) {
      discrepancies.push({
        field,
        severity: Math.abs(diff) > 500 ? 'high' : 'medium',
        declaredValue: declared,
        accountingValue: Number(acct.toFixed(2)),
        difference: diff,
        description: desc,
      });
    }
  };

  checkDiff('standardRatedSalesAED', data.standardRatedSalesAED, salesAED, 'Declared standard-rated sales differ from accounting income ledger.');
  checkDiff('declaredOutputVatAED', data.declaredOutputVatAED, outputVatAED, 'Declared Output VAT differs from ledger Output VAT.');
  checkDiff('standardRatedPurchasesAED', data.standardRatedPurchasesAED, purchasesAED, 'Declared purchases differ from accounting expense ledger.');
  checkDiff('declaredInputVatAED', data.declaredInputVatAED, inputVatAED, 'Declared Input VAT differs from ledger Input VAT.');

  const potentialErrors: string[] = [];
  const vatRatePercentLabel = `${Number((rules.vat.standardRate * 100).toFixed(2))}%`;
  const expectedOutput5 = Number((data.standardRatedSalesAED * rules.vat.standardRate).toFixed(2));
  if (Math.abs(expectedOutput5 - data.declaredOutputVatAED) > 1) {
    potentialErrors.push(
      `Output VAT math warning (${rules.version}): ${vatRatePercentLabel} of ${data.standardRatedSalesAED.toFixed(2)} AED is ${expectedOutput5.toFixed(2)} AED, but ${data.declaredOutputVatAED.toFixed(2)} AED was declared.`
    );
  }
  const expectedInput5 = Number((data.standardRatedPurchasesAED * rules.vat.standardRate).toFixed(2));
  if (data.declaredInputVatAED > expectedInput5 + 1) {
    potentialErrors.push(
      `Input VAT exceeds ${vatRatePercentLabel} of standard-rated purchases (${expectedInput5.toFixed(2)} AED) under ${rules.version}. Check for blocked or non-recoverable input VAT.`
    );
  }

  const recRefs = new Set(records.map((r) => r.reference_number).filter(Boolean));
  const missingInvoiceReferences = invoices
    .filter((inv) => inv.status === 'issued' && !recRefs.has(inv.invoice_number))
    .map((inv) => `${inv.invoice_number} (${Number(inv.grand_total_aed).toFixed(2)} AED)`);

  const returnData = {
    standardRatedSalesAED: data.standardRatedSalesAED,
    zeroRatedSalesAED: data.zeroRatedSalesAED,
    exemptSalesAED: data.exemptSalesAED,
    declaredOutputVatAED: data.declaredOutputVatAED,
    standardRatedPurchasesAED: data.standardRatedPurchasesAED,
    declaredInputVatAED: data.declaredInputVatAED,
    declaredNetVatAED,
  };
  const accountingComputed = {
    salesAED: Number(salesAED.toFixed(2)),
    outputVatAED: Number(outputVatAED.toFixed(2)),
    purchasesAED: Number(purchasesAED.toFixed(2)),
    inputVatAED: Number(inputVatAED.toFixed(2)),
    netVatAED,
  };

  const { data: inserted, error: insErr } = await supabase
    .from('vat_filing_reviews')
    .insert({
      company_id: company.id,
      review_number: generateCode('VATF'),
      tax_period: data.taxPeriod,
      period_start: startStr,
      period_end: endStr,
      due_date: dueDate.toISOString().slice(0, 10),
      rule_version: rules.version,
      return_data: returnData,
      accounting_computed: accountingComputed,
      discrepancies,
      missing_invoice_references: missingInvoiceReferences,
      potential_errors: potentialErrors,
      status: 'draft',
      notes: data.notes || null,
    })
    .select('*')
    .single();
  assertNoDbError(insErr, 'Create VAT filing review');

  const reportDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'vat-filing',
    sourceEntityType: 'VATFilingReview',
    sourceEntityId: inserted.id,
    documentCategory: 'vat_filing_report',
    title: `VAT Return Pre-Filing Review - ${inserted.review_number}`,
    subtitle: `${company.name} | Period: ${data.taxPeriod}`,
    metadataRows: [
      { label: 'TRN', value: company.trn || 'Pending' },
      { label: 'Declared Net VAT', value: `${declaredNetVatAED.toFixed(2)} AED` },
      { label: 'Ledger Net VAT', value: `${netVatAED.toFixed(2)} AED` },
      { label: 'Discrepancies', value: String(discrepancies.length) },
      { label: 'Due Date', value: dueDate.toISOString().slice(0, 10) },
    ],
    sections: [
      {
        heading: 'Discrepancies vs Accounting Ledger',
        body: discrepancies.length
          ? discrepancies.map((d) => `- ${d.field}: Declared ${d.declaredValue} vs Ledger ${d.accountingValue} (Diff ${d.difference})`).join('\n')
          : 'No discrepancies found between VAT return and accounting ledger.',
      },
      {
        heading: 'Potential Errors & Missing Invoices',
        body: [...potentialErrors, ...missingInvoiceReferences.map((m) => `Unlinked Issued Invoice: ${m}`)].join('\n') || 'None detected.',
      },
    ],
  });

  const { data: finalRev } = await supabase
    .from('vat_filing_reviews')
    .update({ report_document_id: reportDoc.id })
    .eq('id', inserted.id)
    .select('*')
    .single();

  res.status(201).json({ review: mapVatFiling(finalRev || inserted), reportDocumentId: reportDoc.id });
});

router.post('/:id/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: review, error } = await supabase
    .from('vat_filing_reviews')
    .update({ status: 'pending_approval' })
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();
  assertNoDbError(error, 'Request VAT filing approval');
  if (!review) throw new AppError('VAT filing review not found', 404);

  const approval = await createApprovalRequest({
    companyId: review.company_id,
    module: 'vat-filing',
    entityType: 'VATFilingReview',
    entityId: review.id,
    actionType: 'APPROVE_VAT_FILING',
    title: `VAT Filing Review ${review.review_number}`,
    summary: `Period ${review.tax_period} | Declared Net VAT: ${Number(review.return_data?.declaredNetVatAED || 0).toFixed(2)} AED | Discrepancies: ${(review.discrepancies || []).length}`,
    requestedBy: req.admin!.email,
  });

  res.json({ review: mapVatFiling(review), approval });
});

router.post('/:id/mark-filed', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: review, error } = await supabase
    .from('vat_filing_reviews')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(error, 'Fetch VAT filing review');
  if (!review) throw new AppError('VAT filing review not found', 404);
  if (review.status !== 'approved') {
    throw new AppError('Admin approval is required before marking VAT return as filed.', 400);
  }
  const { data: updated, error: updErr } = await supabase
    .from('vat_filing_reviews')
    .update({ status: 'filed' })
    .eq('id', review.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Mark VAT return filed');
  res.json({ review: mapVatFiling(updated) });
});

export default router;
