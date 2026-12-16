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

const ctRegSchema = z.object({
  companyId: z.string().min(1),
  legalEntityType: z.enum(['LLC', 'FreeZone', 'SoleEstablishment', 'Branch', 'PJSC', 'Other']).default('LLC'),
  financialYearStartMonth: z.coerce.number().min(1).max(12).default(1),
  financialYearEndMonth: z.coerce.number().min(1).max(12).default(12),
  annualRevenueAED: z.coerce.number().min(0).default(0),
  businessActivity: z.string().min(2),
  authorizedSignatory: z.string().min(2),
});

function mapCtReg(row: Record<string, any>) {
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    caseNumber: row.case_number,
    legalEntityType: row.legal_entity_type,
    tradeLicenseNumber: row.trade_license_number,
    financialYearStartMonth: Number(row.financial_year_start_month),
    financialYearEndMonth: Number(row.financial_year_end_month),
    annualRevenueAED: Number(row.annual_revenue_aed),
    businessActivity: row.business_activity,
    authorizedSignatory: row.authorized_signatory,
    supportingDocumentIds: row.supporting_document_ids || [],
    mandatoryValidationErrors: row.mandatory_validation_errors || [],
    declarationContent: row.declaration_content ?? undefined,
    ftaReferenceNumber: row.fta_reference_number ?? undefined,
    ctTrnIssued: row.ct_trn_issued ?? undefined,
    status: row.status,
    ruleVersion: row.rule_version,
    reportDocumentId: row.report_document_id ?? undefined,
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('corporate_tax_registrations')
    .select('*, companies(id, name, trade_license_number, corporate_tax_trn)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List CT registrations');
  res.json({ cases: (data || []).map(mapCtReg) });
});

router.post('/', validateBody(ctRegSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof ctRegSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company, error: compErr } = await supabase
    .from('companies')
    .select('*')
    .eq('id', data.companyId)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(compErr, 'Lookup company');
  if (!company) throw new AppError('Company not found', 404);

  const { data: docsData } = await supabase
    .from('company_documents')
    .select('id, document_type')
    .eq('company_id', company.id)
    .is('deleted_at', null);
  const docs = docsData || [];

  const mandatoryValidationErrors: string[] = [];
  if (!company.trade_license_number) mandatoryValidationErrors.push('Trade License Number is missing.');
  if (!docs.some((d) => d.document_type === 'trade_license')) mandatoryValidationErrors.push('Trade License copy not uploaded.');
  if (!docs.some((d) => d.document_type === 'emirates_id' || d.document_type === 'passport')) {
    mandatoryValidationErrors.push('Authorized Signatory Emirates ID / Passport copy not uploaded.');
  }

  const approvedRules = await resolveApprovedTaxRules();
  const declarationContent = `UAE CORPORATE TAX REGISTRATION DECLARATION\n\nEntity: ${company.name}\nEntity Type: ${data.legalEntityType}\nTrade License: ${company.trade_license_number}\nBusiness Activity: ${data.businessActivity}\nFinancial Year: Month ${data.financialYearStartMonth} to Month ${data.financialYearEndMonth}\nReported Annual Revenue: ${data.annualRevenueAED.toFixed(2)} AED\nAuthorized Signatory: ${data.authorizedSignatory}\n\nPrepared under UAE Federal Decree-Law No. 47 of 2022 (${approvedRules.version}). Requires explicit Admin approval before EmaraTax submission.`;

  const { data: inserted, error: insErr } = await supabase
    .from('corporate_tax_registrations')
    .insert({
      company_id: company.id,
      case_number: generateCode('CTR'),
      legal_entity_type: data.legalEntityType,
      trade_license_number: company.trade_license_number,
      financial_year_start_month: data.financialYearStartMonth,
      financial_year_end_month: data.financialYearEndMonth,
      annual_revenue_aed: data.annualRevenueAED,
      business_activity: data.businessActivity,
      authorized_signatory: data.authorizedSignatory,
      supporting_document_ids: docs.map((d) => d.id),
      mandatory_validation_errors: mandatoryValidationErrors,
      declaration_content: declarationContent,
      rule_version: approvedRules.version,
      status: 'draft',
    })
    .select('*')
    .single();
  assertNoDbError(insErr, 'Create CT registration');

  const reportDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'ct-registration',
    sourceEntityType: 'CorporateTaxRegistration',
    sourceEntityId: inserted.id,
    documentCategory: 'ct_registration_report',
    title: `Corporate Tax Registration Case - ${inserted.case_number}`,
    subtitle: `${company.name} | ${data.legalEntityType}`,
    metadataRows: [
      { label: 'Case Number', value: inserted.case_number },
      { label: 'Trade License', value: inserted.trade_license_number },
      { label: 'Annual Revenue', value: `${data.annualRevenueAED.toFixed(2)} AED` },
      { label: 'Validation Errors', value: String(mandatoryValidationErrors.length) },
    ],
    sections: [
      { heading: 'Declaration', body: declarationContent },
      {
        heading: 'Mandatory Check Results',
        body: mandatoryValidationErrors.length ? mandatoryValidationErrors.join('\n') : 'All mandatory checks passed.',
      },
    ],
  });

  const { data: finalCase } = await supabase
    .from('corporate_tax_registrations')
    .update({ report_document_id: reportDoc.id })
    .eq('id', inserted.id)
    .select('*')
    .single();

  res.status(201).json({ case: mapCtReg(finalCase || inserted), reportDocumentId: reportDoc.id });
});

router.post('/:id/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: regCase, error } = await supabase
    .from('corporate_tax_registrations')
    .update({ status: 'pending_approval' })
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();
  assertNoDbError(error, 'Request CT registration approval');
  if (!regCase) throw new AppError('CT registration case not found', 404);

  const approval = await createApprovalRequest({
    companyId: regCase.company_id,
    module: 'ct-registration',
    entityType: 'CorporateTaxRegistration',
    entityId: regCase.id,
    actionType: 'APPROVE_CT_REGISTRATION',
    title: `CT Registration ${regCase.case_number}`,
    summary: `Entity Type: ${regCase.legal_entity_type} | Validation Errors: ${(regCase.mandatory_validation_errors || []).length}`,
    requestedBy: req.admin!.email,
  });

  res.json({ case: mapCtReg(regCase), approval });
});

router.patch('/:id/tracking', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: regCase, error } = await supabase
    .from('corporate_tax_registrations')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(error, 'Fetch CT registration case');
  if (!regCase) throw new AppError('CT registration case not found', 404);

  const { status, ftaReferenceNumber, ctTrnIssued } = req.body as {
    status?: 'submitted' | 'registered' | 'rejected';
    ftaReferenceNumber?: string;
    ctTrnIssued?: string;
  };
  if ((status === 'submitted' || status === 'registered') && !['approved_for_submission', 'submitted'].includes(regCase.status)) {
    throw new AppError('Admin approval required before external submission or registration.', 400);
  }

  const updates: Record<string, unknown> = {};
  if (ftaReferenceNumber) updates.fta_reference_number = ftaReferenceNumber;
  if (ctTrnIssued) {
    updates.ct_trn_issued = ctTrnIssued;
    await supabase.from('companies').update({ corporate_tax_trn: ctTrnIssued, ct_registered: true }).eq('id', regCase.company_id);
  }
  if (status) updates.status = status;

  const { data: updated, error: updErr } = await supabase
    .from('corporate_tax_registrations')
    .update(updates)
    .eq('id', regCase.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Update CT registration tracking');
  res.json({ case: mapCtReg(updated) });
});

export default router;
