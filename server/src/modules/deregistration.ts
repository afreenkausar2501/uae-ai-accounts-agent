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
import { createApprovalRequest } from '../approval/approvalService';

const router = createAsyncRouter();

const deregSchema = z.object({
  companyId: z.string().min(1),
  taxType: z.enum(['VAT', 'CorporateTax']),
  reason: z.string().min(3),
  cessationOrThresholdDate: z.string().min(4),
  trailing12MonthsTurnoverAED: z.coerce.number().min(0).default(0),
  outstandingTaxLiabilityAED: z.coerce.number().min(0).default(0),
  outstandingReturnsCount: z.coerce.number().min(0).default(0),
});

function mapDereg(row: Record<string, any>) {
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    caseNumber: row.case_number,
    taxType: row.tax_type,
    reason: row.reason,
    cessationOrThresholdDate: row.cessation_or_threshold_date,
    trailing12MonthsTurnoverAED: Number(row.trailing_12m_turnover_aed),
    outstandingTaxLiabilityAED: Number(row.outstanding_tax_liability_aed),
    outstandingReturnsCount: Number(row.outstanding_returns_count),
    eligibleForDeregistration: Boolean(row.eligible_for_deregistration),
    eligibilityNotes: row.eligibility_notes,
    ruleVersion: row.rule_version,
    missingDocuments: row.missing_documents || [],
    supportingDocumentIds: row.supporting_document_ids || [],
    ftaReferenceNumber: row.fta_reference_number ?? undefined,
    status: row.status,
    history: row.history || [],
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('deregistrations')
    .select('*, companies(id, name, trn, corporate_tax_trn)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List deregistrations');
  res.json({ cases: (data || []).map(mapDereg) });
});

router.post('/', validateBody(deregSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof deregSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company } = await supabase.from('companies').select('id').eq('id', data.companyId).is('deleted_at', null).maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const rules = await resolveApprovedTaxRules({ asOfDate: data.cessationOrThresholdDate.slice(0, 10) });
  const { data: docsData } = await supabase
    .from('company_documents')
    .select('id, document_type')
    .eq('company_id', company.id)
    .is('deleted_at', null);
  const docs = docsData || [];

  const missingDocuments: string[] = [];
  if (!docs.some((d) => d.document_type === 'trade_license')) missingDocuments.push('Trade License / Cancellation Certificate');
  if (data.taxType === 'VAT' && !docs.some((d) => d.document_type === 'vat_certificate')) {
    missingDocuments.push('VAT Registration Certificate');
  }
  if (data.taxType === 'CorporateTax' && !docs.some((d) => d.document_type === 'ct_certificate')) {
    missingDocuments.push('Corporate Tax Registration Certificate');
  }

  let eligible = false;
  let notes = '';

  if (data.outstandingTaxLiabilityAED > 0 || data.outstandingReturnsCount > 0) {
    eligible = false;
    notes = `Deregistration blocked until all outstanding tax liabilities (${data.outstandingTaxLiabilityAED} AED) and returns (${data.outstandingReturnsCount}) are settled per FTA rules (${rules.version}).`;
  } else if (data.taxType === 'VAT') {
    if (
      data.trailing12MonthsTurnoverAED < rules.vat.deregistrationMandatoryThresholdAED ||
      data.reason.toLowerCase().includes('ceas') ||
      data.reason.toLowerCase().includes('liquid')
    ) {
      eligible = true;
      notes = `Eligible for UAE VAT deregistration (turnover below ${rules.vat.deregistrationMandatoryThresholdAED.toLocaleString()} AED or cessation of taxable supplies) under ${rules.version}.`;
    } else if (data.trailing12MonthsTurnoverAED < rules.vat.deregistrationVoluntaryThresholdAED) {
      eligible = true;
      notes = `Potentially eligible for voluntary VAT deregistration (turnover below ${rules.vat.deregistrationVoluntaryThresholdAED.toLocaleString()} AED, subject to 12-month registration rule) under ${rules.version}.`;
    } else {
      eligible = false;
      notes = `Trailing 12-month turnover (${data.trailing12MonthsTurnoverAED.toLocaleString()} AED) exceeds deregistration threshold (${rules.vat.deregistrationVoluntaryThresholdAED.toLocaleString()} AED).`;
    }
  } else {
    eligible = true;
    notes = `Corporate Tax deregistration case prepared (subject to business cessation/liquidation evidence and final CT return settlement) under ${rules.version}.`;
  }

  const { data: inserted, error } = await supabase
    .from('deregistrations')
    .insert({
      company_id: company.id,
      case_number: generateCode('DER'),
      tax_type: data.taxType,
      reason: data.reason,
      cessation_or_threshold_date: data.cessationOrThresholdDate.slice(0, 10),
      trailing_12m_turnover_aed: data.trailing12MonthsTurnoverAED,
      outstanding_tax_liability_aed: data.outstandingTaxLiabilityAED,
      outstanding_returns_count: data.outstandingReturnsCount,
      eligible_for_deregistration: eligible,
      eligibility_notes: notes,
      rule_version: rules.version,
      missing_documents: missingDocuments,
      supporting_document_ids: docs.map((d) => d.id),
      status: 'draft',
      history: [{ status: 'draft', changedBy: req.admin!.email, changedAt: new Date().toISOString(), note: 'Deregistration case created' }],
    })
    .select('*')
    .single();
  assertNoDbError(error, 'Create deregistration case');
  res.status(201).json({ case: mapDereg(inserted) });
});

router.post('/:id/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: deregCase, error: fetchErr } = await supabase
    .from('deregistrations')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(fetchErr, 'Fetch deregistration case');
  if (!deregCase) throw new AppError('Deregistration case not found', 404);

  const history = Array.isArray(deregCase.history) ? [...deregCase.history] : [];
  history.push({ status: 'pending_approval', changedBy: req.admin!.email, changedAt: new Date().toISOString(), note: 'Submitted for Admin approval' });

  const { data: updated, error: updErr } = await supabase
    .from('deregistrations')
    .update({ status: 'pending_approval', history })
    .eq('id', deregCase.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Update deregistration pending approval');

  const approval = await createApprovalRequest({
    companyId: deregCase.company_id,
    module: 'deregistration',
    entityType: 'Deregistration',
    entityId: deregCase.id,
    actionType: 'APPROVE_DEREGISTRATION',
    title: `${deregCase.tax_type} Deregistration ${deregCase.case_number}`,
    summary: `Eligible: ${deregCase.eligible_for_deregistration ? 'Yes' : 'No'} | Outstanding Liability: ${deregCase.outstanding_tax_liability_aed} AED`,
    requestedBy: req.admin!.email,
  });

  res.json({ case: mapDereg(updated), approval });
});

router.patch('/:id/tracking', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: deregCase, error: fetchErr } = await supabase
    .from('deregistrations')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(fetchErr, 'Fetch deregistration case');
  if (!deregCase) throw new AppError('Deregistration case not found', 404);

  const { status, ftaReferenceNumber } = req.body as { status?: 'submitted' | 'deregistered' | 'rejected'; ftaReferenceNumber?: string };
  if ((status === 'submitted' || status === 'deregistered') && !['approved_for_submission', 'submitted'].includes(deregCase.status)) {
    throw new AppError('Admin approval required before submitting or completing deregistration.', 400);
  }

  const history = Array.isArray(deregCase.history) ? [...deregCase.history] : [];
  if (status) history.push({ status, changedBy: req.admin!.email, changedAt: new Date().toISOString(), note: ftaReferenceNumber || '' });

  const { data: updated, error: updErr } = await supabase
    .from('deregistrations')
    .update({
      ...(ftaReferenceNumber ? { fta_reference_number: ftaReferenceNumber } : {}),
      ...(status ? { status, history } : {}),
    })
    .eq('id', deregCase.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Update deregistration tracking');
  res.json({ case: mapDereg(updated) });
});

export default router;
