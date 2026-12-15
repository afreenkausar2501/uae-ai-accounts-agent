import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { callConfiguredLLM, getAIStatus } from '../ai/llmProvider';
import { MODULE_CATALOG, runCentralAIAgent } from '../ai/centralAgent';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { uploadMultipleDocuments } from '../middleware/upload';
import { extractDocumentContent } from '../document-processing/documentExtractor';
import { UploadedFileInput } from '../ai/workflowOrchestrator';
import { AppError } from '../middleware/errorHandler';

const router = createAsyncRouter();

const commandSchema = z.object({
  instruction: z.string().min(1),
  companyId: z.string().optional(),
  documentText: z.string().optional(),
  conversationId: z.string().optional(),
});

router.get('/status', (_req: AuthRequest, res: Response) => {
  res.json({
    aiStatus: getAIStatus(),
    modules: MODULE_CATALOG,
  });
});

router.post('/test-connection', async (_req: AuthRequest, res: Response) => {
  const status = getAIStatus();
  if (!status.configured) {
    res.json({
      connected: false,
      aiStatus: status,
      error: `Missing ${status.requiredEnvVar} in .env`,
    });
    return;
  }

  const probe = await callConfiguredLLM({
    systemPrompt: 'Reply with OK.',
    userPrompt: 'Ping',
  });
  res.json({
    connected: probe.executionMode === 'llm',
    aiStatus: status,
    replyPreview: probe.text.slice(0, 80),
    error: probe.error,
  });
});

router.get('/actions', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('ai_actions')
    .select('*, companies(id, name, trn)')
    .eq('admin_id', req.admin!.id)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(50);

  assertNoDbError(error, 'List AI processing history');

  const actions = (data || []).map((a) => ({
    _id: a.id,
    id: a.id,
    conversationId: a.conversation_id,
    companyId: toCompanyRef(a.companies),
    module: a.module,
    instruction: a.instruction,
    providerUsed: a.provider_used,
    executionMode: a.execution_mode,
    extractedData: a.extracted_data,
    suggestedFields: a.suggested_fields,
    missingFields: a.missing_fields || [],
    inconsistencies: a.inconsistencies || [],
    status: a.status,
    createdAt: a.created_at,
  }));

  res.json({ actions });
});

router.get('/conversations', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('ai_conversations')
    .select('*, ai_messages(*)')
    .eq('admin_id', req.admin!.id)
    .is('deleted_at', null)
    .order('updated_at', { ascending: false })
    .limit(25);

  assertNoDbError(error, 'List AI conversations');

  const conversations = (data || []).map((c) => ({
    _id: c.id,
    id: c.id,
    adminId: c.admin_id,
    companyId: c.company_id ?? undefined,
    title: c.title,
    messages: (c.ai_messages || []).map((m: Record<string, unknown>) => ({
      role: m.role,
      content: m.content,
      detectedModule: m.detected_module,
      aiActionId: m.ai_action_id,
      timestamp: m.created_at,
    })),
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  }));

  res.json({ conversations });
});

router.post('/command', validateBody(commandSchema), async (req: AuthRequest, res: Response) => {
  const body = req.body as z.infer<typeof commandSchema>;
  const result = await runCentralAIAgent({
    admin: req.admin!,
    instruction: body.instruction,
    companyId: body.companyId,
    documentText: body.documentText,
    conversationId: body.conversationId,
  });
  res.json(result);
});

router.post('/command-with-file', uploadMultipleDocuments, async (req: AuthRequest, res: Response) => {
  const fileMap = (req.files as Record<string, Express.Multer.File[]> | undefined) || {};
  const uploadedFiles = [...(fileMap.files || []), ...(fileMap.file || [])];

  const rawInstruction = typeof req.body.instruction === 'string' ? req.body.instruction.trim() : '';
  if (!rawInstruction && uploadedFiles.length === 0) {
    throw new AppError('Please provide an instruction or attach at least one document.', 400);
  }

  const instruction =
    rawInstruction ||
    "Process these uploaded documents: extract company and financial details, verify records, check expiry dates, and prepare required compliance tasks.";

  const companyId = req.body.companyId ? String(req.body.companyId) : undefined;
  const conversationId = req.body.conversationId ? String(req.body.conversationId) : undefined;

  const processedFiles: UploadedFileInput[] = [];
  for (const f of uploadedFiles) {
    const extracted = await extractDocumentContent(f.path, f.originalname);
    processedFiles.push({
      path: f.path,
      originalname: f.originalname,
      mimetype: f.mimetype,
      size: f.size,
      extracted,
    });
  }

  const result = await runCentralAIAgent({
    admin: req.admin!,
    instruction,
    companyId,
    files: processedFiles,
    conversationId,
  });

  res.json({
    ...result,
    extractedMeta: processedFiles.map((f) => ({
      fileName: f.originalname,
      documentType: f.extracted.detectedDocumentType,
      extractionMethod: f.extracted.extractionMethod,
      confidence: f.extracted.confidence,
      rowsCount: f.extracted.rows.length,
    })),
  });
});

export default router;
