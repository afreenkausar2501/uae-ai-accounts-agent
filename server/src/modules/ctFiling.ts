import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { calculateCorporateTax } from '../config/uaeTaxRules';
import { resolveApprovedTaxRules } from '../services/taxRuleService';
import { generateCode } from '../utils/idGenerator';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { createApprovalRequest } from '../approval/approvalService';

const router = createAsyncRouter();

const ctFilingSchema = z.object({
  companyId: z.string().min(1),
  taxPeriod: z.string().min(3),
  periodStart: z.string().min(4),
  periodEnd: z.string().min(4),
  totalIncomeAED: z.coerce.number().min(0).optional(),
  totalExpensesAED: z.coerce.number().min(0).optional(),
  nonDeductibleExpensesAED: z.coerce.number().min(0).default(0),
  entertainmentExpensesAED: z.coerce.number().min(0).default(0),
  exemptIncomeAED: z.coerce.number().min(0).default(0),
  electSmallBusinessRelief: z.boolean().default(false),
  taxAdjustments: z
    .array(
      z.object({
        description: z.string(),
        type: z.enum(['add_back', 'deduction', 'exempt']),
        amountAED: z.coerce.number(),
        legalReference: z.string().optional(),
      })
    )
    .default([]),
});

function mapCtFiling(row: Record<string, any>) {
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    reviewNumber: row.review_number,
    taxPeriod: row.tax_period,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    filingDeadline: row.filing_deadline,
    ruleVersion: row.rule_version,
    totalIncomeAED: Number(row.total_income_aed),
    totalExpensesAED: Number(row.total_expenses_aed),
    accountingProfitAED: Number(row.accounting_profit_aed),
    deductibleExpensesAED: Number(row.deductible_expenses_aed),
    nonDeductibleExpensesAED: Number(row.non_deductible_expenses_aed),
    entertainmentExpensesAED: Number(row.entertainment_expenses_aed),
    entertainmentDisallowedAED: Number(row.entertainment_disallowed_aed),
    exemptIncomeAED: Number(row.exempt_income_aed),
    adjustedTaxableIncomeAED: Number(row.adjusted_taxable_income_aed),
    zeroBracketTaxableAED: Number(row.zero_bracket_taxable_aed),
    standardBracketTaxableAED: Number(row.standard_bracket_taxable_aed),
    corporateTaxPayableAED: Number(row.corporate_tax_payable_aed),
    electSmallBusinessRelief: Boolean(row.elect_small_business_relief),
    smallBusinessReliefApplied: Boolean(row.small_business_relief_applied),
    taxAdjustments: row.tax_adjustments || [],
    missingDocuments: row.missing_documents || [],
    aiReviewNotes: row.ai_review_notes ?? undefined,
    status: row.status,
    reportDocumentId: row.report_document_id ?? undefined,
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('corporate_tax_filing_reviews')
    .select('*, companies(id, name, corporate_tax_trn)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List CT filing reviews');
  res.json({ reviews: (data || []).map(mapCtFiling) });
});

router.post('/', validateBody(ctFilingSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof ctFilingSchema>;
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
  const rules = await resolveApprovedTaxRules({ asOfDate: endStr });
  const filingDeadline = new Date(endStr);
  filingDeadline.setMonth(filingDeadline.getMonth() + rules.corporateTax.filingDeadlineMonthsAfterPeriodEnd);

  const [recRes, docsRes] = await Promise.all([
    supabase
      .from('financial_records')
      .select('type, amount_aed, deductible_for_ct')
      .eq('company_id', company.id)
      .is('deleted_at', null)
      .gte('transaction_date', startStr)
      .lte('transaction_date', endStr),
    supabase.from('company_documents').select('document_type').eq('company_id', company.id).is('deleted_at', null),
  ]);

  const records = recRes.data || [];
  const docs = docsRes.data || [];

  const ledgerIncome = records.filter((r) => r.type === 'income').reduce((s, r) => s + Number(r.amount_aed || 0), 0);
  const ledgerExpense = records.filter((r) => r.type === 'expense').reduce((s, r) => s + Number(r.amount_aed || 0), 0);
  const ledgerNonDeductible = records
    .filter((r) => r.type === 'expense' && !r.deductible_for_ct)
    .reduce((s, r) => s + Number(r.amount_aed || 0), 0);

  const totalIncomeAED = typeof data.totalIncomeAED === 'number' ? data.totalIncomeAED : Number(ledgerIncome.toFixed(2));
  const totalExpensesAED = typeof data.totalExpensesAED === 'number' ? data.totalExpensesAED : Number(ledgerExpense.toFixed(2));
  const accountingProfitAED = Number((totalIncomeAED - totalExpensesAED).toFixed(2));
  const nonDeductibleAddBacksAED = Math.max(data.nonDeductibleExpensesAED, ledgerNonDeductible);

  const ctCalc = calculateCorporateTax({
    accountingProfitAED,
    annualRevenueAED: totalIncomeAED,
    nonDeductibleAddBacksAED,
    entertainmentExpensesAED: data.entertainmentExpensesAED,
    exemptIncomeAED: data.exemptIncomeAED,
    taxPeriodEnd: endStr,
    electSmallBusinessRelief: data.electSmallBusinessRelief,
    ruleVersion: rules.version,
  });

  const missingDocuments: string[] = [];
  if (!docs.some((d) => d.document_type === 'financial_statement')) missingDocuments.push('Audited / Signed Financial Statements');
  if (!docs.some((d) => d.document_type === 'trade_license')) missingDocuments.push('Valid Trade License');
  if (!docs.some((d) => d.document_type === 'ct_certificate') && !company.ct_registered) {
    missingDocuments.push('Corporate Tax Registration Certificate');
  }

  const { data: inserted, error: insErr } = await supabase
    .from('corporate_tax_filing_reviews')
    .insert({
      company_id: company.id,
      review_number: generateCode('CTF'),
      tax_period: data.taxPeriod,
      period_start: startStr,
      period_end: endStr,
      filing_deadline: filingDeadline.toISOString().slice(0, 10),
      rule_version: ctCalc.ruleVersion,
      total_income_aed: totalIncomeAED,
      total_expenses_aed: totalExpensesAED,
      accounting_profit_aed: accountingProfitAED,
      deductible_expenses_aed: Math.max(0, totalExpensesAED - nonDeductibleAddBacksAED),
      non_deductible_expenses_aed: nonDeductibleAddBacksAED,
      entertainment_expenses_aed: data.entertainmentExpensesAED,
      entertainment_disallowed_aed: ctCalc.entertainmentDisallowedAED,
      exempt_income_aed: data.exemptIncomeAED,
      adjusted_taxable_income_aed: ctCalc.adjustedTaxableIncomeAED,
      zero_bracket_taxable_aed: ctCalc.zeroBracketTaxableAED,
      standard_bracket_taxable_aed: ctCalc.standardBracketTaxableAED,
      corporate_tax_payable_aed: ctCalc.corporateTaxPayableAED,
      elect_small_business_relief: data.electSmallBusinessRelief,
      small_business_relief_applied: ctCalc.smallBusinessReliefApplied,
      tax_adjustments: data.taxAdjustments,
      missing_documents: missingDocuments,
      ai_review_notes: `Rule ${ctCalc.ruleVersion}: 0% on first ${rules.corporateTax.zeroRateThresholdAED.toLocaleString()} AED, ${rules.corporateTax.standardRatePercent}% above. Effective rate: ${ctCalc.effectiveTaxRatePercent}%.`,
      status: 'draft',
    })
    .select('*')
    .single();
  assertNoDbError(insErr, 'Create CT filing review');

  const reportDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'ct-filing',
    sourceEntityType: 'CorporateTaxFilingReview',
    sourceEntityId: inserted.id,
    documentCategory: 'ct_filing_report',
    title: `UAE Corporate Tax Review Report - ${inserted.review_number}`,
    subtitle: `${company.name} | Period: ${data.taxPeriod}`,
    metadataRows: [
      { label: 'Accounting Profit', value: `${accountingProfitAED.toFixed(2)} AED` },
      { label: 'Adjusted Taxable Income', value: `${ctCalc.adjustedTaxableIncomeAED.toFixed(2)} AED` },
      { label: 'Corporate Tax Payable', value: `${ctCalc.corporateTaxPayableAED.toFixed(2)} AED` },
      { label: 'Small Business Relief', value: ctCalc.smallBusinessReliefApplied ? 'Applied (0 AED)' : 'Not Applied' },
      { label: 'Filing Deadline', value: filingDeadline.toISOString().slice(0, 10) },
    ],
    sections: [
      {
        heading: 'Tax Computation Breakdown',
        body: `Income: ${totalIncomeAED.toFixed(2)} AED\nExpenses: ${totalExpensesAED.toFixed(2)} AED\nNon-Deductible Add-backs: ${nonDeductibleAddBacksAED.toFixed(2)} AED\n50% Disallowed Entertainment: ${ctCalc.entertainmentDisallowedAED.toFixed(2)} AED\n0% Bracket: ${ctCalc.zeroBracketTaxableAED.toFixed(2)} AED\n9% Bracket: ${ctCalc.standardBracketTaxableAED.toFixed(2)} AED\nTax Payable: ${ctCalc.corporateTaxPayableAED.toFixed(2)} AED`,
      },
      {
        heading: 'Missing Documents',
        body: missingDocuments.length ? missingDocuments.join('\n') : 'All required supporting documents provided.',
      },
    ],
  });

  const { data: finalRev } = await supabase
    .from('corporate_tax_filing_reviews')
    .update({ report_document_id: reportDoc.id })
    .eq('id', inserted.id)
    .select('*')
    .single();

  res.status(201).json({ review: mapCtFiling(finalRev || inserted), reportDocumentId: reportDoc.id });
});

router.post('/:id/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: review, error } = await supabase
    .from('corporate_tax_filing_reviews')
    .update({ status: 'pending_approval' })
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();
  assertNoDbError(error, 'Request CT filing approval');
  if (!review) throw new AppError('CT filing review not found', 404);

  const approval = await createApprovalRequest({
    companyId: review.company_id,
    module: 'ct-filing',
    entityType: 'CorporateTaxFilingReview',
    entityId: review.id,
    actionType: 'APPROVE_CT_FILING',
    title: `CT Filing Review ${review.review_number}`,
    summary: `Taxable Income: ${Number(review.adjusted_taxable_income_aed).toFixed(2)} AED | CT Payable: ${Number(review.corporate_tax_payable_aed).toFixed(2)} AED`,
    requestedBy: req.admin!.email,
  });

  res.json({ review: mapCtFiling(review), approval });
});

router.post('/:id/finalize', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: review, error } = await supabase
    .from('corporate_tax_filing_reviews')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(error, 'Fetch CT filing review');
  if (!review) throw new AppError('CT filing review not found', 404);
  if (review.status !== 'approved') {
    throw new AppError('Admin approval is required before finalizing Corporate Tax filing.', 400);
  }
  const { data: updated, error: updErr } = await supabase
    .from('corporate_tax_filing_reviews')
    .update({ status: 'finalized' })
    .eq('id', review.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Finalize CT filing review');
  res.json({ review: mapCtFiling(updated) });
});

export default router;
