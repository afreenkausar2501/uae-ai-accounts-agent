import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { getAIStatus } from '../ai/llmProvider';
import { MODULE_CATALOG, runCentralAIAgent } from '../ai/centralAgent';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError } from '../db/mappers';
import { uploadDocument } from '../middleware/upload';
import { extractDocumentContent } from '../document-processing/documentExtractor';

const router = createAsyncRouter();

const commandSchema = z.object({
  instruction: z.string().min(2),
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

router.post('/command-with-file', uploadDocument.single('file'), async (req: AuthRequest, res: Response) => {
  const instruction = String(req.body.instruction || 'Extract and analyze this document.');
  const companyId = req.body.companyId ? String(req.body.companyId) : undefined;
  const conversationId = req.body.conversationId ? String(req.body.conversationId) : undefined;

  let documentText = '';
  let extractedMeta = null;
  if (req.file) {
    const extracted = await extractDocumentContent(req.file.path, req.file.originalname);
    documentText = extracted.rawText;
    extractedMeta = {
      fileName: extracted.fileName,
      extractionMethod: extracted.extractionMethod,
      confidence: extracted.confidence,
      rowsCount: extracted.rows.length,
    };
  }

  const result = await runCentralAIAgent({
    admin: req.admin!,
    instruction,
    companyId,
    documentText,
    conversationId,
  });

  res.json({ ...result, extractedMeta });
});

export default router;
