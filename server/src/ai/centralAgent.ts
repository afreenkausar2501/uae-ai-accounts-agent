import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapCompany } from '../db/mappers';
import { callConfiguredLLM, getAIStatus } from './llmProvider';
import { evaluateVATEligibility, validateUAETRN, calculateCorporateTax } from '../config/uaeTaxRules';
import { extractStructuredFieldsFromText } from '../document-processing/documentExtractor';
import { IAdmin } from '../types/models';

export const MODULE_CATALOG = [
  { slug: 'data-entry', route: '/modules/data-entry', label: 'Data Entry' },
  { slug: 'data-verification', route: '/modules/data-verification', label: 'Data Verification' },
  { slug: 'bank-reconciliation', route: '/modules/bank-reconciliation', label: 'Bank Reconciliation' },
  { slug: 'invoice-creation', route: '/modules/invoice-creation', label: 'Invoice Creation' },
  { slug: 'vat-declaration', route: '/modules/vat-declaration', label: 'VAT Registration Declaration' },
  { slug: 'vat-registration', route: '/modules/vat-registration', label: 'VAT Registration' },
  { slug: 'vat-filing', route: '/modules/vat-filing', label: 'Checking VAT Filing Company' },
  { slug: 'ct-filing', route: '/modules/ct-filing', label: 'Checking CT Filing Company' },
  { slug: 'expiry-documents', route: '/modules/expiry-documents', label: 'Finding Expiry Documents' },
  { slug: 'ct-registration', route: '/modules/ct-registration', label: 'CT Registration' },
  { slug: 'compliance', route: '/modules/compliance', label: 'Creating Compliance' },
  { slug: 'fta-reconsideration', route: '/modules/fta-reconsideration', label: 'Tax Reconsideration Letter for FTA' },
  { slug: 'deregistration', route: '/modules/deregistration', label: 'De-Registration' },
  { slug: 'deregistration-declaration', route: '/modules/deregistration-declaration', label: 'Declaration for De-Registration' },
  { slug: 'stamp-sign', route: '/modules/stamp-sign', label: 'Create Stamp and Sign' },
] as const;

export function routeInstructionToModule(instruction: string): { module: string; route: string; label: string } {
  const q = instruction.toLowerCase();
  const rules: Array<{ keywords: string[]; slug: string }> = [
    { keywords: ['reconsideration', 'penalty', 'fta letter', 'appeal'], slug: 'fta-reconsideration' },
    { keywords: ['deregistration declaration', 'declaration for deregistration', 'declaration for de-registration'], slug: 'deregistration-declaration' },
    { keywords: ['deregister', 'deregistration', 'de-registration', 'cancel vat', 'cancel ct'], slug: 'deregistration' },
    { keywords: ['stamp', 'signature', 'sign document', 'seal'], slug: 'stamp-sign' },
    { keywords: ['bank statement', 'reconcile', 'reconciliation', 'unmatched'], slug: 'bank-reconciliation' },
    { keywords: ['invoice', 'tax invoice', 'bill customer'], slug: 'invoice-creation' },
    { keywords: ['vat declaration', 'vat registration declaration', 'vat eligibility'], slug: 'vat-declaration' },
    { keywords: ['vat registration', 'register for vat', 'trn application'], slug: 'vat-registration' },
    { keywords: ['vat filing', 'vat return', 'output vat', 'input vat'], slug: 'vat-filing' },
    { keywords: ['corporate tax filing', 'ct filing', 'corporate tax return', 'ct return', 'profit adjustment'], slug: 'ct-filing' },
    { keywords: ['corporate tax registration', 'ct registration', 'register corporate tax'], slug: 'ct-registration' },
    { keywords: ['expir', 'trade license', 'expired', 'renewal'], slug: 'expiry-documents' },
    { keywords: ['compliance', 'deadline', 'calendar', 'overdue task'], slug: 'compliance' },
    { keywords: ['verify', 'verification', 'anomaly', 'duplicate', 'validate trn'], slug: 'data-verification' },
    { keywords: ['enter', 'data entry', 'add company', 'import'], slug: 'data-entry' },
  ];

  for (const rule of rules) {
    if (rule.keywords.some((kw) => q.includes(kw))) {
      const found = MODULE_CATALOG.find((m) => m.slug === rule.slug)!;
      return { module: found.slug, route: found.route, label: found.label };
    }
  }
  return { module: 'data-entry', route: '/modules/data-entry', label: 'Data Entry' };
}

export async function runCentralAIAgent(params: {
  admin: IAdmin;
  instruction: string;
  companyId?: string;
  documentText?: string;
  conversationId?: string;
}) {
  const supabase = getSupabaseAdmin();
  const aiStatus = getAIStatus();
  const target = routeInstructionToModule(params.instruction);

  const companyPromise = params.companyId
    ? supabase.from('companies').select('*').eq('id', params.companyId).is('deleted_at', null).maybeSingle()
    : Promise.resolve({ data: null, error: null });

  const todayIso = new Date().toISOString().slice(0, 10);

  const [companyRes, approvalsRes, expiredDocsRes, overdueTasksRes, finRes] = await Promise.all([
    companyPromise,
    supabase.from('approvals').select('id', { count: 'exact', head: true }).eq('status', 'pending').is('deleted_at', null),
    supabase.from('company_documents').select('id', { count: 'exact', head: true }).eq('expiry_status', 'expired').is('deleted_at', null),
    supabase
      .from('compliance_tasks')
      .select('id', { count: 'exact', head: true })
      .in('status', ['pending', 'overdue'])
      .lt('due_date', todayIso)
      .is('deleted_at', null),
    params.companyId
      ? supabase.from('financial_records').select('type, amount_aed').eq('company_id', params.companyId).is('deleted_at', null)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const company = companyRes.data ? mapCompany(companyRes.data) : null;
  const pendingApprovalsCount = approvalsRes.count || 0;
  const expiredDocsCount = expiredDocsRes.count || 0;
  const overdueComplianceCount = overdueTasksRes.count || 0;
  const finRows = (finRes.data || []) as Array<{ type: string; amount_aed: number }>;

  const extractedFromDoc = params.documentText ? extractStructuredFieldsFromText(params.documentText) : null;

  const missingFields: string[] = [];
  const inconsistencies: string[] = [];
  const suggestedFields: Record<string, unknown> = {};

  if (company) {
    if (!company.trn) missingFields.push('Company TRN (15 digits)');
    else {
      const trnCheck = validateUAETRN(company.trn);
      if (!trnCheck.valid) inconsistencies.push(`Invalid TRN format: ${trnCheck.reason}`);
    }
    if (!company.tradeLicenseNumber) missingFields.push('Trade License Number');
    if (!company.tradeLicenseExpiry) missingFields.push('Trade License Expiry Date');
  }

  if (extractedFromDoc) {
    if (extractedFromDoc.trn) suggestedFields.trn = extractedFromDoc.trn;
    if (extractedFromDoc.tradeLicenseNumber) suggestedFields.tradeLicenseNumber = extractedFromDoc.tradeLicenseNumber;
    if (extractedFromDoc.expiryDate) suggestedFields.expiryDate = extractedFromDoc.expiryDate;
    if (extractedFromDoc.iban) suggestedFields.iban = extractedFromDoc.iban;
    if (extractedFromDoc.emails[0]) suggestedFields.email = extractedFromDoc.emails[0];
    if (extractedFromDoc.amountsAED.length > 0) suggestedFields.detectedAmountsAED = extractedFromDoc.amountsAED.slice(0, 10);
  }

  const incomeTotal = finRows.filter((f) => f.type === 'income').reduce((s, f) => s + Number(f.amount_aed || 0), 0);
  const expenseTotal = finRows.filter((f) => f.type === 'expense').reduce((s, f) => s + Number(f.amount_aed || 0), 0);

  const computedFigures: Record<string, unknown> = {};
  if (target.module.includes('vat')) {
    computedFigures.vatEligibility = evaluateVATEligibility({
      trailing12MonthsTaxableTurnoverAED: incomeTotal,
      expectedNext30DaysTaxableTurnoverAED: 0,
    });
  }
  if (target.module.includes('ct')) {
    computedFigures.corporateTaxEstimate = calculateCorporateTax({
      accountingProfitAED: Math.max(0, incomeTotal - expenseTotal),
      annualRevenueAED: incomeTotal,
      taxPeriodEnd: todayIso,
    });
  }

  let assistantResponse = '';
  let executionMode: 'llm' | 'deterministic_fallback' | 'unconfigured' = 'deterministic_fallback';

  if (aiStatus.configured) {
    const llmResult = await callConfiguredLLM({
      systemPrompt: `You are the UAE AI Accounts Department Agent for an accounting and tax consultancy in the UAE.
Never execute external FTA submissions, legal declarations, or final signatures without explicit human admin approval.
Always reference AED currency, UAE FTA rules (VAT 5% Federal Decree-Law No. 8 of 2017, Corporate Tax 9% above 375,000 AED Federal Decree-Law No. 47 of 2022), and mark outputs as subject to Admin Review.`,
      userPrompt: JSON.stringify({
        instruction: params.instruction,
        detectedModule: target,
        company: company ? { name: company.name, trn: company.trn, emirate: company.emirate, tradeLicenseNumber: company.tradeLicenseNumber } : null,
        financialSummaryAED: { incomeTotal, expenseTotal },
        extractedFromDoc,
        missingFields,
        inconsistencies,
        computedFigures,
        systemSnapshot: { pendingApprovalsCount, expiredDocsCount, overdueComplianceCount },
      }),
    });

    if (llmResult.executionMode === 'llm' && llmResult.text) {
      assistantResponse = llmResult.text;
      executionMode = 'llm';
    } else {
      assistantResponse = `LLM provider (${aiStatus.provider}) returned an error: ${llmResult.error}. Falling back to structured UAE rule analysis.`;
      executionMode = 'deterministic_fallback';
    }
  }

  if (!assistantResponse || executionMode === 'deterministic_fallback') {
    const lines = [
      `Routed to **${target.label}** (\`${target.route}\`).`,
      company ? `Active Company: **${company.name}** (${company.emirate}).` : 'No specific company selected — operating at portfolio scope.',
      `System Snapshot: ${pendingApprovalsCount} pending approvals, ${expiredDocsCount} expired documents, ${overdueComplianceCount} overdue compliance tasks.`,
    ];
    if (Object.keys(suggestedFields).length > 0) {
      lines.push(`Extracted Document Fields: ${JSON.stringify(suggestedFields)}`);
    }
    if (missingFields.length > 0) {
      lines.push(`Missing Mandatory Fields: ${missingFields.join(', ')}.`);
    }
    if (inconsistencies.length > 0) {
      lines.push(`Detected Inconsistencies: ${inconsistencies.join('; ')}.`);
    }
    if (!aiStatus.configured) {
      lines.push(`AI Provider Note: ${aiStatus.message}`);
    }
    lines.push('Human-in-the-Loop Guardrail: All drafts, filings, and official actions require explicit Admin approval before finalization.');
    assistantResponse = lines.join('\n\n');
  }

  let conversationId = params.conversationId || '';
  if (conversationId) {
    const { data: existingConv } = await supabase
      .from('ai_conversations')
      .select('id')
      .eq('id', conversationId)
      .eq('admin_id', params.admin.id)
      .is('deleted_at', null)
      .maybeSingle();
    if (!existingConv) conversationId = '';
  }

  if (!conversationId) {
    const { data: newConv, error: convErr } = await supabase
      .from('ai_conversations')
      .insert({
        admin_id: params.admin.id,
        company_id: company?.id || null,
        title: params.instruction.slice(0, 60),
      })
      .select('id')
      .single();
    assertNoDbError(convErr, 'Create AI conversation');
    if (!newConv) throw new Error('Failed to create AI conversation');
    conversationId = newConv.id;
  }

  const { data: aiAction, error: actionErr } = await supabase
    .from('ai_actions')
    .insert({
      conversation_id: conversationId,
      admin_id: params.admin.id,
      company_id: company?.id || null,
      module: target.module,
      instruction: params.instruction,
      provider_used: `${aiStatus.provider}:${aiStatus.model}`,
      execution_mode: executionMode,
      extracted_data: extractedFromDoc || null,
      suggested_fields: suggestedFields,
      missing_fields: missingFields,
      inconsistencies,
      recommended_next_step: `Review prepared output in ${target.label} and submit for Admin approval if ready.`,
      requires_approval: true,
      status: 'pending_review',
    })
    .select('id')
    .single();
  assertNoDbError(actionErr, 'Create AI action');
  if (!aiAction) throw new Error('Failed to create AI action');

  const { error: msgErr } = await supabase.from('ai_messages').insert([
    {
      conversation_id: conversationId,
      role: 'user',
      content: params.instruction,
    },
    {
      conversation_id: conversationId,
      role: 'assistant',
      content: assistantResponse,
      detected_module: target.module,
      ai_action_id: aiAction.id,
    },
  ]);
  assertNoDbError(msgErr, 'Insert AI conversation messages');

  return {
    conversationId,
    aiActionId: aiAction.id,
    detectedModule: target,
    executionMode,
    aiStatus,
    assistantResponse,
    suggestedFields,
    missingFields,
    inconsistencies,
    computedFigures,
    requiresApproval: true,
  };
}
