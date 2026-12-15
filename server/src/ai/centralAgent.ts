import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError } from '../db/mappers';
import { callConfiguredLLM, getAIStatus } from './llmProvider';
import { IAdmin } from '../types/models';
import { orchestrateAutomatedWorkflow, UploadedFileInput } from './workflowOrchestrator';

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
    { keywords: ['enter', 'data entry', 'add company', 'import', 'process'], slug: 'data-entry' },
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
  files?: UploadedFileInput[];
  conversationId?: string;
}) {
  const supabase = getSupabaseAdmin();
  const aiStatus = getAIStatus();
  let target = routeInstructionToModule(params.instruction);

  // If LLM is configured, use LLM first to identify the most accurate module
  if (aiStatus.configured) {
    const routeLlm = await callConfiguredLLM({
      systemPrompt: `Identify the single best primary module slug from: ${MODULE_CATALOG.map((m) => m.slug).join(', ')}. Reply with JSON {"module":"<slug>"} only.`,
      userPrompt: JSON.stringify({
        instruction: params.instruction,
        files: (params.files || []).map((f) => ({ name: f.originalname, type: f.extracted.detectedDocumentType })),
      }),
      jsonMode: true,
    });
    if (routeLlm.executionMode === 'llm' && routeLlm.text) {
      try {
        const parsed = JSON.parse(routeLlm.text) as { module?: string };
        const matched = MODULE_CATALOG.find((m) => m.slug === parsed.module);
        if (matched) target = { module: matched.slug, route: matched.route, label: matched.label };
      } catch {
        // Keep keyword match
      }
    }
  }

  // Execute automated multi-module workflow engine
  const orchestration = await orchestrateAutomatedWorkflow({
    admin: params.admin,
    instruction: params.instruction,
    companyId: params.companyId,
    primaryModule: target.module,
    files: params.files || [],
  });

  let assistantResponse = '';
  let executionMode: 'llm' | 'deterministic_fallback' = 'deterministic_fallback';
  let llmError: string | undefined;

  if (aiStatus.configured) {
    const llmResult = await callConfiguredLLM({
      systemPrompt: `You are the UAE AI Accounts Department Agent.
Summarize the ACTUAL database execution results below concisely and professionally.
Never invent figures or claim an unapproved filing/signature was submitted externally.
Always list the company, executed tasks, missing info, generated PDFs, and pending Admin approvals.`,
      userPrompt: JSON.stringify({
        instruction: params.instruction,
        company: orchestration.company ? { name: orchestration.company.name, trn: orchestration.company.trn } : null,
        executedModules: orchestration.executedModules,
        completedTasks: orchestration.completedTasks,
        failedTasks: orchestration.failedTasks,
        missingFields: orchestration.missingFields,
        inconsistencies: orchestration.inconsistencies,
        generatedDocuments: orchestration.generatedDocuments,
        approvalsCreated: orchestration.approvalsCreated,
      }),
    });

    if (llmResult.executionMode === 'llm' && llmResult.text) {
      assistantResponse = llmResult.text;
      executionMode = 'llm';
    } else if (llmResult.error) {
      llmError = llmResult.error;
    }
  }

  if (!assistantResponse) {
    const lines: string[] = [];
    lines.push(
      orchestration.extractedDocuments.length > 0
        ? '**Document processing completed.**'
        : `**Automated workflow executed via ${target.label}.**`
    );
    if (orchestration.company) {
      lines.push(`**Company:** ${orchestration.company.name}${orchestration.company.trn ? ` (TRN: ${orchestration.company.trn})` : ''}`);
    }
    if (orchestration.completedTasks.length > 0) {
      lines.push(`**Results:**\n${orchestration.completedTasks.map((t) => `- ${t}`).join('\n')}`);
    }
    if (orchestration.failedTasks.length > 0) {
      lines.push(`**Failed Tasks:**\n${orchestration.failedTasks.map((t) => `- ${t}`).join('\n')}`);
    }
    if (orchestration.missingFields.length > 0) {
      lines.push(`**Missing Information Identified:**\n${orchestration.missingFields.map((m) => `- ${m}`).join('\n')}`);
    }
    if (orchestration.inconsistencies.length > 0) {
      lines.push(`**Inconsistencies Detected:**\n${orchestration.inconsistencies.map((i) => `- ${i}`).join('\n')}`);
    }
    if (llmError) {
      lines.push(`**AI Provider Error:** ${llmError}`);
    } else if (!aiStatus.configured) {
      lines.push(`**AI Provider Status:** ${aiStatus.message} (Set \`${aiStatus.requiredEnvVar}\` in \`.env\` to enable live LLM reasoning.)`);
    }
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
        company_id: orchestration.company?.id || null,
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
      company_id: orchestration.company?.id || null,
      module: target.module,
      instruction: params.instruction,
      provider_used: `${aiStatus.provider}:${aiStatus.model}`,
      execution_mode: executionMode,
      extracted_data: {
        documents: orchestration.extractedDocuments,
        timeline: orchestration.timeline,
        generatedDocuments: orchestration.generatedDocuments,
      },
      suggested_fields: {
        executedModules: orchestration.executedModules,
        completedTasks: orchestration.completedTasks,
      },
      missing_fields: orchestration.missingFields,
      inconsistencies: orchestration.inconsistencies,
      recommended_next_step:
        orchestration.approvalsCreated.length > 0
          ? 'Review and approve the prepared tasks in Admin Approvals.'
          : `Review processed records in ${target.label}.`,
      requires_approval: orchestration.approvalsCreated.length > 0,
      approval_id: orchestration.approvalsCreated[0]?.id || null,
      status: orchestration.failedTasks.length > 0 ? 'error' : 'completed',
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
    company: orchestration.company,
    executedModules: orchestration.executedModules,
    timeline: orchestration.timeline,
    completedTasks: orchestration.completedTasks,
    failedTasks: orchestration.failedTasks,
    missingFields: orchestration.missingFields,
    inconsistencies: orchestration.inconsistencies,
    extractedDocuments: orchestration.extractedDocuments,
    generatedDocuments: orchestration.generatedDocuments,
    approvalsCreated: orchestration.approvalsCreated,
    computedFigures: orchestration.computedFigures,
    requiresApproval: orchestration.approvalsCreated.length > 0,
  };
}
