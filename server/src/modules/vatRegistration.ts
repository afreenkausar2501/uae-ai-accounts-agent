import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { validateUAETRN } from '../config/uaeTaxRules';
import { resolveApprovedTaxRules } from '../services/taxRuleService';
import { generateCode } from '../utils/idGenerator';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { createApprovalRequest } from '../approval/approvalService';
import { recordAudit } from '../services/auditService';

const router = createAsyncRouter();

const vatRegSchema = z.object({
  companyId: z.string().min(1),
  declarationId: z.string().optional(),
  businessActivities: z.string().min(3),
  authorizedSignatory: z.string().min(2),
  iban: z.string().optional(),
  notes: z.string().optional(),
});

function mapVatReg(row: Record<string, any>) {
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    caseNumber: row.case_number,
    declarationId: row.declaration_id ?? undefined,
    businessDetails: row.business_details,
    supportingDocumentIds: row.supporting_document_ids || [],
    ftaReferenceNumber: row.fta_reference_number ?? undefined,
    trnIssued: row.trn_issued ?? undefined,
    certificateDocumentId: row.certificate_document_id ?? undefined,
    submissionDate: row.submission_date ?? undefined,
    status: row.status,
    ruleVersion: row.rule_version,
    verificationIssues: row.verification_issues || [],
    reportDocumentId: row.report_document_id ?? undefined,
    notes: row.notes ?? undefined,
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('vat_registrations')
    .select('*, companies(id, name, trn, trade_license_number)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List VAT registrations');
  res.json({ cases: (data || []).map(mapVatReg) });
});

router.post('/', validateBody(vatRegSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof vatRegSchema>;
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

  const verificationIssues: string[] = [];
  if (!company.trade_license_number) verificationIssues.push('Missing Trade License Number');
  if (!docs.some((d) => d.document_type === 'trade_license')) verificationIssues.push('Trade License document not uploaded');
  if (!data.iban) verificationIssues.push('Company IBAN not supplied for FTA registration profile');

  const businessDetails = {
    legalName: company.legal_name || company.name,
    tradeLicenseNumber: company.trade_license_number,
    emirate: company.emirate,
    businessActivities: data.businessActivities,
    authorizedSignatory: data.authorizedSignatory,
    iban: data.iban,
  };

  const approvedRules = await resolveApprovedTaxRules();
  const { data: inserted, error: insErr } = await supabase
    .from('vat_registrations')
    .insert({
      company_id: company.id,
      case_number: generateCode('VATR'),
      declaration_id: data.declarationId || null,
      business_details: businessDetails,
      supporting_document_ids: docs.map((d) => d.id),
      rule_version: approvedRules.version,
      verification_issues: verificationIssues,
      status: 'draft',
      notes: data.notes || null,
    })
    .select('*')
    .single();
  assertNoDbError(insErr, 'Create VAT registration case');

  const reportDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'vat-registration',
    sourceEntityType: 'VATRegistration',
    sourceEntityId: inserted.id,
    documentCategory: 'vat_registration_report',
    title: `VAT Registration Application Package - ${inserted.case_number}`,
    subtitle: `${company.name} | Rule ${inserted.rule_version}`,
    metadataRows: [
      { label: 'Legal Name', value: businessDetails.legalName },
      { label: 'Trade License', value: businessDetails.tradeLicenseNumber },
      { label: 'Authorized Signatory', value: businessDetails.authorizedSignatory },
      { label: 'Supporting Docs', value: String(docs.length) },
      { label: 'Status', value: inserted.status },
    ],
    sections: [
      {
        heading: 'Pre-Submission Verification Checks',
        body: verificationIssues.length ? verificationIssues.join('\n') : 'All mandatory business and document checks passed.',
      },
      {
        heading: 'FTA Portal Integration Notice',
        body: 'Prepared for administrator review. External FTA EmaraTax submission requires explicit administrator approval and authorized portal credentials.',
      },
    ],
  });

  const { data: finalCase } = await supabase
    .from('vat_registrations')
    .update({ report_document_id: reportDoc.id })
    .eq('id', inserted.id)
    .select('*')
    .single();

  res.status(201).json({ case: mapVatReg(finalCase || inserted), reportDocumentId: reportDoc.id });
});

router.post('/:id/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: regCase, error } = await supabase
    .from('vat_registrations')
    .update({ status: 'pending_approval' })
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();
  assertNoDbError(error, 'Request VAT registration approval');
  if (!regCase) throw new AppError('VAT registration case not found', 404);

  const approval = await createApprovalRequest({
    companyId: regCase.company_id,
    module: 'vat-registration',
    entityType: 'VATRegistration',
    entityId: regCase.id,
    actionType: 'APPROVE_VAT_REGISTRATION_SUBMISSION',
    title: `VAT Registration ${regCase.case_number}`,
    summary: `Legal Name: ${regCase.business_details?.legalName || ''} | Issues: ${(regCase.verification_issues || []).length}`,
    requestedBy: req.admin!.email,
  });

  res.json({ case: mapVatReg(regCase), approval });
});

router.patch('/:id/tracking', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: regCase, error } = await supabase
    .from('vat_registrations')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(error, 'Fetch VAT registration case');
  if (!regCase) throw new AppError('VAT registration case not found', 404);

  const { status, ftaReferenceNumber, trnIssued, submissionDate } = req.body as {
    status?: 'submitted' | 'registered' | 'rejected';
    ftaReferenceNumber?: string;
    trnIssued?: string;
    submissionDate?: string;
  };

  if ((status === 'submitted' || status === 'registered') && !['approved_for_submission', 'submitted'].includes(regCase.status)) {
    throw new AppError('Admin approval is required before marking VAT registration as submitted or registered.', 400);
  }

  const updates: Record<string, unknown> = {};
  if (trnIssued) {
    const approvedRules = await resolveApprovedTaxRules();
    const trnCheck = validateUAETRN(trnIssued, approvedRules.version);
    if (!trnCheck.valid) throw new AppError(trnCheck.reason || 'Invalid UAE TRN', 400);
    updates.trn_issued = trnIssued;
    await supabase.from('companies').update({ trn: trnIssued, vat_registered: true }).eq('id', regCase.company_id);
  }
  if (ftaReferenceNumber) updates.fta_reference_number = ftaReferenceNumber;
  if (submissionDate) updates.submission_date = submissionDate.slice(0, 10);
  if (status) updates.status = status;

  const { data: updated, error: updErr } = await supabase
    .from('vat_registrations')
    .update(updates)
    .eq('id', regCase.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Update VAT registration tracking');

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: regCase.company_id,
    module: 'vat-registration',
    action: 'UPDATE_VAT_REGISTRATION_TRACKING',
    entityType: 'VATRegistration',
    entityId: regCase.id,
    details: { status: updated.status, ftaReferenceNumber, trnIssued },
    ipAddress: req.ip,
  });

  res.json({ case: mapVatReg(updated) });
});

export default router;
