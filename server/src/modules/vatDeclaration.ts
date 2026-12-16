import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { evaluateVATEligibility } from '../config/uaeTaxRules';
import { resolveApprovedTaxRules } from '../services/taxRuleService';
import { generateCode } from '../utils/idGenerator';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { createApprovalRequest } from '../approval/approvalService';
import { callConfiguredLLM, getAIStatus } from '../ai/llmProvider';
import { recordAudit } from '../services/auditService';

const router = createAsyncRouter();

const declarationSchema = z.object({
  companyId: z.string().min(1),
  taxPeriod: z.string().min(3),
  trailing12MonthsTaxableTurnoverAED: z.coerce.number().min(0).optional(),
  expectedNext30DaysTaxableTurnoverAED: z.coerce.number().min(0).default(0),
  exemptSuppliesAED: z.coerce.number().min(0).default(0),
  importsSubjectToReverseChargeAED: z.coerce.number().min(0).default(0),
  declarationContent: z.string().optional(),
});

function mapDeclaration(row: Record<string, any>) {
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    declarationNumber: row.declaration_number,
    taxPeriod: row.tax_period,
    trailing12MonthsTaxableTurnoverAED: Number(row.trailing_12m_taxable_turnover_aed),
    expectedNext30DaysTaxableTurnoverAED: Number(row.expected_next_30d_taxable_turnover_aed),
    exemptSuppliesAED: Number(row.exempt_supplies_aed),
    importsSubjectToReverseChargeAED: Number(row.imports_reverse_charge_aed),
    eligibilityResult: row.eligibility_result,
    eligibilityRationale: row.eligibility_rationale,
    ruleVersion: row.rule_version,
    documentChecklist: row.document_checklist || [],
    aiReviewSummary: row.ai_review_summary ?? undefined,
    declarationContent: row.declaration_content,
    status: row.status,
    pdfDocumentId: row.pdf_document_id ?? undefined,
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('vat_declarations')
    .select('*, companies(id, name, trn, trade_license_number)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List VAT declarations');
  res.json({ declarations: (data || []).map(mapDeclaration) });
});

router.post('/', validateBody(declarationSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof declarationSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company, error: compErr } = await supabase
    .from('companies')
    .select('*')
    .eq('id', data.companyId)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(compErr, 'Fetch company');
  if (!company) throw new AppError('Company not found', 404);

  const oneYearAgo = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const [incRes, docsRes] = await Promise.all([
    supabase
      .from('financial_records')
      .select('amount_aed, vat_category')
      .eq('company_id', company.id)
      .eq('type', 'income')
      .is('deleted_at', null)
      .gte('transaction_date', oneYearAgo),
    supabase.from('company_documents').select('id, document_type').eq('company_id', company.id).is('deleted_at', null),
  ]);

  const incomeRecords = incRes.data || [];
  const docs = docsRes.data || [];

  const computedTurnover = incomeRecords
    .filter((r) => r.vat_category === 'standard_5' || r.vat_category === 'zero_rated')
    .reduce((sum, r) => sum + Number(r.amount_aed || 0), 0);

  const trailingTurnover =
    typeof data.trailing12MonthsTaxableTurnoverAED === 'number'
      ? data.trailing12MonthsTaxableTurnoverAED
      : Number(computedTurnover.toFixed(2));

  const approvedRules = await resolveApprovedTaxRules();
  const eligibility = evaluateVATEligibility({
    trailing12MonthsTaxableTurnoverAED: trailingTurnover,
    expectedNext30DaysTaxableTurnoverAED: data.expectedNext30DaysTaxableTurnoverAED,
    ruleVersion: approvedRules.version,
  });

  const requiredTypes = [
    { label: 'Valid UAE Trade License', docType: 'trade_license' },
    { label: 'Memorandum of Association (MOA)', docType: 'moa' },
    { label: 'Authorized Signatory Emirates ID / Passport', docType: 'emirates_id' },
    { label: 'Bank Account / IBAN Letter or Statement', docType: 'bank_statement' },
  ];

  const documentChecklist = requiredTypes.map((reqDoc) => {
    const matched = docs.find((d) => d.document_type === reqDoc.docType);
    return {
      documentType: reqDoc.label,
      required: true,
      provided: Boolean(matched),
      documentId: matched?.id,
    };
  });

  const missingDocs = documentChecklist.filter((c) => !c.provided).map((c) => c.documentType);
  let aiReviewSummary =
    missingDocs.length === 0
      ? 'All required supporting documents are on file. Eligibility calculated under UAE Federal Decree-Law No. 8 of 2017.'
      : `Missing required supporting documents: ${missingDocs.join(', ')}.`;

  const aiStatus = getAIStatus();
  if (aiStatus.configured) {
    const llm = await callConfiguredLLM({
      systemPrompt: 'Provide a concise UAE VAT registration document readiness review for an admin.',
      userPrompt: JSON.stringify({ company: company.name, eligibility, missingDocs, trailingTurnover }),
    });
    if (llm.executionMode === 'llm' && llm.text) aiReviewSummary = llm.text;
  }

  const declarationContent =
    data.declarationContent ||
    `UAE VAT REGISTRATION TURNOVER DECLARATION\n\nEntity: ${company.name}\nTrade License: ${company.trade_license_number} (${company.emirate})\nTax Period Reference: ${data.taxPeriod}\nTrailing 12-Month Taxable Supplies: ${trailingTurnover.toFixed(2)} AED\nExpected Next 30-Day Taxable Supplies: ${data.expectedNext30DaysTaxableTurnoverAED.toFixed(2)} AED\nExempt Supplies: ${data.exemptSuppliesAED.toFixed(2)} AED\nImports (Reverse Charge): ${data.importsSubjectToReverseChargeAED.toFixed(2)} AED\n\nEligibility Determination (${eligibility.ruleVersion}): ${eligibility.eligibility}\n${eligibility.rationale}\n\nNote: Subject to Administrator verification and approval prior to FTA portal filing.`;

  const { data: inserted, error: insErr } = await supabase
    .from('vat_declarations')
    .insert({
      company_id: company.id,
      declaration_number: generateCode('VATD'),
      tax_period: data.taxPeriod,
      trailing_12m_taxable_turnover_aed: trailingTurnover,
      expected_next_30d_taxable_turnover_aed: data.expectedNext30DaysTaxableTurnoverAED,
      exempt_supplies_aed: data.exemptSuppliesAED,
      imports_reverse_charge_aed: data.importsSubjectToReverseChargeAED,
      eligibility_result: eligibility.eligibility,
      eligibility_rationale: eligibility.rationale,
      rule_version: eligibility.ruleVersion,
      document_checklist: documentChecklist,
      ai_review_summary: aiReviewSummary,
      declaration_content: declarationContent,
      status: 'draft',
    })
    .select('*')
    .single();
  assertNoDbError(insErr, 'Create VAT declaration');

  const pdfDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'vat-declaration',
    sourceEntityType: 'VATDeclaration',
    sourceEntityId: inserted.id,
    documentCategory: 'vat_declaration_pdf',
    title: `VAT Registration Declaration - ${inserted.declaration_number}`,
    subtitle: `${company.name} | Rule ${inserted.rule_version}`,
    metadataRows: [
      { label: 'Company', value: company.name },
      { label: 'Eligibility', value: inserted.eligibility_result },
      { label: '12M Taxable Turnover', value: `${trailingTurnover.toFixed(2)} AED` },
      { label: 'Next 30D Expected', value: `${data.expectedNext30DaysTaxableTurnoverAED.toFixed(2)} AED` },
      { label: 'Status', value: inserted.status },
    ],
    sections: [
      { heading: 'Declaration Text', body: declarationContent },
      { heading: 'AI Document Review', body: aiReviewSummary },
    ],
  });

  const { data: finalDecl } = await supabase
    .from('vat_declarations')
    .update({ pdf_document_id: pdfDoc.id })
    .eq('id', inserted.id)
    .select('*')
    .single();

  res.status(201).json({ declaration: mapDeclaration(finalDecl || inserted), pdfDocumentId: pdfDoc.id });
});

router.post('/:id/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: decl, error } = await supabase
    .from('vat_declarations')
    .update({ status: 'pending_approval' })
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();
  assertNoDbError(error, 'Request VAT declaration approval');
  if (!decl) throw new AppError('VAT declaration not found', 404);

  const approval = await createApprovalRequest({
    companyId: decl.company_id,
    module: 'vat-declaration',
    entityType: 'VATDeclaration',
    entityId: decl.id,
    actionType: 'APPROVE_VAT_DECLARATION',
    title: `VAT Declaration ${decl.declaration_number}`,
    summary: `Eligibility: ${decl.eligibility_result} | 12M Turnover: ${Number(decl.trailing_12m_taxable_turnover_aed).toFixed(2)} AED`,
    requestedBy: req.admin!.email,
  });

  res.json({ declaration: mapDeclaration(decl), approval });
});

router.post('/:id/finalize', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: decl, error } = await supabase
    .from('vat_declarations')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(error, 'Fetch VAT declaration');
  if (!decl) throw new AppError('VAT declaration not found', 404);
  if (decl.status !== 'approved') {
    throw new AppError('VAT declaration must be approved by Admin before finalization.', 400);
  }

  const { data: updated, error: updErr } = await supabase
    .from('vat_declarations')
    .update({ status: 'finalized' })
    .eq('id', decl.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Finalize VAT declaration');

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: decl.company_id,
    module: 'vat-declaration',
    action: 'FINALIZE_VAT_DECLARATION',
    entityType: 'VATDeclaration',
    entityId: decl.id,
    ipAddress: req.ip,
  });

  res.json({ declaration: mapDeclaration(updated) });
});

export default router;
