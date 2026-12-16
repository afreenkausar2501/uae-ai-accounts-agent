import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { generateCode } from '../utils/idGenerator';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { createApprovalRequest } from '../approval/approvalService';
import { resolveApprovedTaxRules } from '../services/taxRuleService';

const router = createAsyncRouter();

const deregDeclSchema = z.object({
  companyId: z.string().min(1),
  deregistrationId: z.string().optional(),
  taxType: z.enum(['VAT', 'CorporateTax']),
  reason: z.string().min(3),
  effectiveDate: z.string().min(4),
  finalTaxableTurnoverAED: z.coerce.number().min(0).default(0),
  finalAssetsValueAED: z.coerce.number().min(0).default(0),
  finalLiabilitiesAED: z.coerce.number().min(0).default(0),
});

function mapDeregDecl(row: Record<string, any>) {
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    deregistrationId: row.deregistration_id ?? undefined,
    declarationNumber: row.declaration_number,
    taxType: row.tax_type,
    reason: row.reason,
    effectiveDate: row.effective_date,
    finalTaxableTurnoverAED: Number(row.final_taxable_turnover_aed),
    finalAssetsValueAED: Number(row.final_assets_value_aed),
    finalLiabilitiesAED: Number(row.final_liabilities_aed),
    supportingDocumentsVerified: Boolean(row.supporting_documents_verified),
    declarationContent: row.declaration_content,
    status: row.status,
    pdfDocumentId: row.pdf_document_id ?? undefined,
    history: row.history || [],
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('deregistration_declarations')
    .select('*, companies(id, name, trn)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List deregistration declarations');
  res.json({ declarations: (data || []).map(mapDeregDecl) });
});

router.post('/', validateBody(deregDeclSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof deregDeclSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company } = await supabase.from('companies').select('*').eq('id', data.companyId).is('deleted_at', null).maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const { count: docCount } = await supabase
    .from('company_documents')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', company.id)
    .is('deleted_at', null);

  const docsLen = docCount || 0;
  const supportingDocumentsVerified = docsLen > 0;
  const approvedRules = await resolveApprovedTaxRules({ asOfDate: data.effectiveDate.slice(0, 10) });
  const thresholdSummary =
    data.taxType === 'VAT'
      ? `VAT Deregistration Thresholds (${approvedRules.version}): Mandatory < ${approvedRules.vat.deregistrationMandatoryThresholdAED.toLocaleString()} AED, Voluntary < ${approvedRules.vat.deregistrationVoluntaryThresholdAED.toLocaleString()} AED`
      : `Corporate Tax Final Return & Clearance under ${approvedRules.version} (${approvedRules.corporateTax.filingDeadlineMonthsAfterPeriodEnd} months filing rule)`;

  const declarationContent = `OFFICIAL DECLARATION FOR UAE ${data.taxType.toUpperCase()} DEREGISTRATION\n\nCompany Name: ${company.name}\nTRN / Tax ID: ${data.taxType === 'VAT' ? company.trn || 'N/A' : company.corporate_tax_trn || 'N/A'}\nTrade License Number: ${company.trade_license_number}\nEffective Deregistration Date: ${data.effectiveDate}\nApplicable Rule Reference: ${thresholdSummary}\nReason for Deregistration: ${data.reason}\n\nFinal Financial Position (AED):\n- Final Taxable Turnover: ${data.finalTaxableTurnoverAED.toFixed(2)} AED\n- Final Business Assets Value: ${data.finalAssetsValueAED.toFixed(2)} AED\n- Final Outstanding Liabilities: ${data.finalLiabilitiesAED.toFixed(2)} AED\nSupporting Documents on File: ${docsLen} (${supportingDocumentsVerified ? 'Verified presence' : 'Pending upload'})\n\nWe declare that the particulars provided above are true and complete to the best of our knowledge, subject to formal Administrator approval prior to finalization.`;

  const { data: inserted, error } = await supabase
    .from('deregistration_declarations')
    .insert({
      company_id: company.id,
      deregistration_id: data.deregistrationId || null,
      declaration_number: generateCode('DERD'),
      tax_type: data.taxType,
      reason: data.reason,
      effective_date: data.effectiveDate.slice(0, 10),
      final_taxable_turnover_aed: data.finalTaxableTurnoverAED,
      final_assets_value_aed: data.finalAssetsValueAED,
      final_liabilities_aed: data.finalLiabilitiesAED,
      supporting_documents_verified: supportingDocumentsVerified,
      declaration_content: declarationContent,
      status: 'draft',
      history: [{ version: 1, changedBy: req.admin!.email, changedAt: new Date().toISOString(), note: 'Auto-generated declaration' }],
    })
    .select('*')
    .single();
  assertNoDbError(error, 'Create deregistration declaration');

  const pdfDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'deregistration-declaration',
    sourceEntityType: 'DeregistrationDeclaration',
    sourceEntityId: inserted.id,
    documentCategory: 'deregistration_declaration_pdf',
    title: `Deregistration Declaration - ${inserted.declaration_number}`,
    subtitle: `${company.name} | ${data.taxType}`,
    metadataRows: [
      { label: 'Declaration #', value: inserted.declaration_number },
      { label: 'Tax Type', value: data.taxType },
      { label: 'Effective Date', value: data.effectiveDate },
      { label: 'Final Turnover', value: `${data.finalTaxableTurnoverAED.toFixed(2)} AED` },
    ],
    sections: [{ heading: 'Declaration Statement', body: declarationContent }],
  });

  const { data: finalDecl } = await supabase
    .from('deregistration_declarations')
    .update({ pdf_document_id: pdfDoc.id })
    .eq('id', inserted.id)
    .select('*')
    .single();

  res.status(201).json({ declaration: mapDeregDecl(finalDecl || inserted), pdfDocumentId: pdfDoc.id });
});

router.put('/:id', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: decl, error } = await supabase
    .from('deregistration_declarations')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(error, 'Fetch deregistration declaration');
  if (!decl) throw new AppError('Deregistration declaration not found', 404);

  const { declarationContent } = req.body as { declarationContent: string };
  if (!declarationContent) throw new AppError('declarationContent is required', 400);

  const history = Array.isArray(decl.history) ? [...decl.history] : [];
  history.push({ version: history.length + 1, changedBy: req.admin!.email, changedAt: new Date().toISOString(), note: 'Admin edited declaration' });

  const pdfDoc = await generateStructuredPdfDocument({
    companyId: decl.company_id,
    module: 'deregistration-declaration',
    sourceEntityType: 'DeregistrationDeclaration',
    sourceEntityId: decl.id,
    documentCategory: 'deregistration_declaration_pdf',
    title: `Deregistration Declaration - ${decl.declaration_number}`,
    metadataRows: [{ label: 'Declaration #', value: decl.declaration_number }, { label: 'Version', value: String(history.length) }],
    sections: [{ heading: 'Declaration Statement', body: declarationContent }],
  });

  const { data: updated, error: updErr } = await supabase
    .from('deregistration_declarations')
    .update({ declaration_content: declarationContent, history, pdf_document_id: pdfDoc.id })
    .eq('id', decl.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Update deregistration declaration');

  res.json({ declaration: mapDeregDecl(updated), pdfDocumentId: pdfDoc.id });
});

router.post('/:id/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: decl, error } = await supabase
    .from('deregistration_declarations')
    .update({ status: 'pending_approval' })
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();
  assertNoDbError(error, 'Request deregistration declaration approval');
  if (!decl) throw new AppError('Deregistration declaration not found', 404);

  const approval = await createApprovalRequest({
    companyId: decl.company_id,
    module: 'deregistration-declaration',
    entityType: 'DeregistrationDeclaration',
    entityId: decl.id,
    actionType: 'APPROVE_DEREGISTRATION_DECLARATION',
    title: `Deregistration Declaration ${decl.declaration_number}`,
    summary: `${decl.tax_type} | Effective: ${String(decl.effective_date).slice(0, 10)}`,
    requestedBy: req.admin!.email,
  });

  res.json({ declaration: mapDeregDecl(decl), approval });
});

router.post('/:id/finalize', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: decl, error } = await supabase
    .from('deregistration_declarations')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(error, 'Fetch deregistration declaration');
  if (!decl) throw new AppError('Declaration not found', 404);
  if (decl.status !== 'approved') {
    throw new AppError('Admin approval is required before finalizing deregistration declaration.', 400);
  }
  const { data: updated, error: updErr } = await supabase
    .from('deregistration_declarations')
    .update({ status: 'finalized' })
    .eq('id', decl.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Finalize deregistration declaration');
  res.json({ declaration: mapDeregDecl(updated) });
});

export default router;
