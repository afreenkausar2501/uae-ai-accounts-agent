import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { generateCode } from '../utils/idGenerator';
import { callConfiguredLLM, getAIStatus } from '../ai/llmProvider';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { createApprovalRequest } from '../approval/approvalService';
import { resolveApprovedTaxRules } from '../services/taxRuleService';

const router = createAsyncRouter();

const letterSchema = z.object({
  companyId: z.string().min(1),
  taxType: z.enum(['VAT', 'CorporateTax', 'Excise']).default('VAT'),
  ftaDecisionReference: z.string().min(2),
  ftaDecisionDate: z.string().min(4),
  assessmentNumber: z.string().optional(),
  penaltyAmountAED: z.coerce.number().min(0).default(0),
  reasonForReconsideration: z.string().min(5),
  legalGroundsSummary: z.string().optional(),
});

function mapLetter(row: Record<string, any>) {
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    letterNumber: row.letter_number,
    taxType: row.tax_type,
    ftaDecisionReference: row.fta_decision_reference,
    ftaDecisionDate: row.fta_decision_date,
    assessmentNumber: row.assessment_number ?? undefined,
    penaltyAmountAED: Number(row.penalty_amount_aed),
    reasonForReconsideration: row.reason_for_reconsideration,
    legalGroundsSummary: row.legal_grounds_summary ?? undefined,
    draftContent: row.draft_content,
    generatedByAI: Boolean(row.generated_by_ai),
    aiProviderUsed: row.ai_provider_used ?? undefined,
    status: row.status,
    pdfDocumentId: row.pdf_document_id ?? undefined,
    history: row.history || [],
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('fta_reconsideration_letters')
    .select('*, companies(id, name, trn, trade_license_number)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List FTA reconsideration letters');
  res.json({ letters: (data || []).map(mapLetter) });
});

router.post('/', validateBody(letterSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof letterSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company } = await supabase
    .from('companies')
    .select('*')
    .eq('id', data.companyId)
    .is('deleted_at', null)
    .maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const aiStatus = getAIStatus();
  const approvedRules = await resolveApprovedTaxRules({ asOfDate: data.ftaDecisionDate.slice(0, 10) });
  let generatedByAI = false;
  let aiProviderUsed = 'template_fallback';

  let draftContent = `To: Federal Tax Authority (FTA) - United Arab Emirates\nDate: ${new Date().toISOString().slice(0, 10)}\nSubject: Request for Tax Reconsideration — Decision Ref: ${data.ftaDecisionReference}\n\nTaxpayer Name: ${company.name}\nTRN: ${company.trn || 'N/A'}\nTrade License Number: ${company.trade_license_number}\nTax Type: ${data.taxType}\nAssessment / Reference: ${data.assessmentNumber || 'N/A'}\nPenalty / Disputed Amount: ${data.penaltyAmountAED.toFixed(2)} AED\nDecision Date: ${data.ftaDecisionDate}\nApplicable Rule Version: ${approvedRules.version} (${approvedRules.officialSourceReference})\n\nDear Honorable Committee,\n\nPursuant to Article 27 of UAE Federal Decree-Law No. 28 of 2022 on Tax Procedures (and applicable tax legislation), we respectfully submit this Request for Reconsideration regarding FTA Decision Reference ${data.ftaDecisionReference}.\n\nGrounds & Reason for Reconsideration:\n${data.reasonForReconsideration}\n\n${data.legalGroundsSummary ? `Supporting Legal & Factual Basis:\n${data.legalGroundsSummary}\n\n` : ''}In light of the supporting documentation attached hereto, we kindly request the Federal Tax Authority to reconsider and waive/adjust the assessed penalty of ${data.penaltyAmountAED.toFixed(2)} AED.\n\nRespectfully submitted for Administrator review and authorized signature,\n${company.name}`;

  if (aiStatus.configured) {
    const llm = await callConfiguredLLM({
      systemPrompt:
        'Draft a formal, respectful UAE Federal Tax Authority (FTA) Tax Reconsideration Letter citing UAE Tax Procedures Law principles without fabricating facts or signatures. Mark clearly for authorized signatory approval.',
      userPrompt: JSON.stringify({
        company: { name: company.name, trn: company.trn, tradeLicenseNumber: company.trade_license_number, emirate: company.emirate },
        ...data,
      }),
    });
    if (llm.executionMode === 'llm' && llm.text) {
      draftContent = llm.text;
      generatedByAI = true;
      aiProviderUsed = `${aiStatus.provider}:${aiStatus.model}`;
    }
  }

  const { data: inserted, error: insErr } = await supabase
    .from('fta_reconsideration_letters')
    .insert({
      company_id: company.id,
      letter_number: generateCode('FTA'),
      tax_type: data.taxType,
      fta_decision_reference: data.ftaDecisionReference,
      fta_decision_date: data.ftaDecisionDate.slice(0, 10),
      assessment_number: data.assessmentNumber || null,
      penalty_amount_aed: data.penaltyAmountAED,
      reason_for_reconsideration: data.reasonForReconsideration,
      legal_grounds_summary: data.legalGroundsSummary || null,
      draft_content: draftContent,
      generated_by_ai: generatedByAI,
      ai_provider_used: aiProviderUsed,
      status: 'draft',
      history: [{ version: 1, editedBy: req.admin!.email, editedAt: new Date().toISOString(), summary: 'Initial reconsideration letter generated' }],
    })
    .select('*')
    .single();
  assertNoDbError(insErr, 'Create FTA reconsideration letter');

  const pdfDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'fta-reconsideration',
    sourceEntityType: 'FTAReconsideration',
    sourceEntityId: inserted.id,
    documentCategory: 'fta_reconsideration_pdf',
    title: `FTA Tax Reconsideration Letter - ${inserted.letter_number}`,
    subtitle: `${company.name} | Ref: ${data.ftaDecisionReference}`,
    metadataRows: [
      { label: 'Taxpayer', value: company.name },
      { label: 'TRN', value: company.trn || 'N/A' },
      { label: 'Decision Ref', value: data.ftaDecisionReference },
      { label: 'Disputed Amount', value: `${data.penaltyAmountAED.toFixed(2)} AED` },
      { label: 'Draft Mode', value: generatedByAI ? `AI (${aiProviderUsed})` : 'Structured Template (No LLM Key)' },
    ],
    sections: [{ heading: 'Formal Reconsideration Submission', body: draftContent }],
  });

  const { data: finalLetter } = await supabase
    .from('fta_reconsideration_letters')
    .update({ pdf_document_id: pdfDoc.id })
    .eq('id', inserted.id)
    .select('*')
    .single();

  res.status(201).json({ letter: mapLetter(finalLetter || inserted), pdfDocumentId: pdfDoc.id, aiStatus });
});

router.put('/:id', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: letter, error } = await supabase
    .from('fta_reconsideration_letters')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(error, 'Fetch FTA letter');
  if (!letter) throw new AppError('Reconsideration letter not found', 404);

  const { draftContent } = req.body as { draftContent: string };
  if (!draftContent) throw new AppError('draftContent is required', 400);

  const history = Array.isArray(letter.history) ? [...letter.history] : [];
  history.push({
    version: history.length + 1,
    editedBy: req.admin!.email,
    editedAt: new Date().toISOString(),
    summary: 'Edited letter content by Admin',
  });

  const { data: company } = await supabase.from('companies').select('name').eq('id', letter.company_id).maybeSingle();
  const pdfDoc = await generateStructuredPdfDocument({
    companyId: letter.company_id,
    module: 'fta-reconsideration',
    sourceEntityType: 'FTAReconsideration',
    sourceEntityId: letter.id,
    documentCategory: 'fta_reconsideration_pdf',
    title: `FTA Tax Reconsideration Letter - ${letter.letter_number}`,
    subtitle: `${company?.name || ''} | Ref: ${letter.fta_decision_reference}`,
    metadataRows: [
      { label: 'Letter #', value: letter.letter_number },
      { label: 'Decision Ref', value: letter.fta_decision_reference },
      { label: 'Version', value: String(history.length) },
    ],
    sections: [{ heading: 'Formal Reconsideration Submission', body: draftContent }],
  });

  const { data: updated, error: updErr } = await supabase
    .from('fta_reconsideration_letters')
    .update({
      draft_content: draftContent,
      history,
      pdf_document_id: pdfDoc.id,
    })
    .eq('id', letter.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Update FTA letter');

  res.json({ letter: mapLetter(updated), pdfDocumentId: pdfDoc.id });
});

router.post('/:id/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: letter, error } = await supabase
    .from('fta_reconsideration_letters')
    .update({ status: 'pending_approval' })
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();
  assertNoDbError(error, 'Request FTA letter approval');
  if (!letter) throw new AppError('Letter not found', 404);

  const approval = await createApprovalRequest({
    companyId: letter.company_id,
    module: 'fta-reconsideration',
    entityType: 'FTAReconsideration',
    entityId: letter.id,
    actionType: 'APPROVE_FTA_RECONSIDERATION',
    title: `FTA Reconsideration ${letter.letter_number}`,
    summary: `Decision ${letter.fta_decision_reference} | Penalty: ${Number(letter.penalty_amount_aed).toFixed(2)} AED`,
    requestedBy: req.admin!.email,
  });

  res.json({ letter: mapLetter(letter), approval });
});

export default router;
