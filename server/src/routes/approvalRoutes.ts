import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { decideApproval } from '../approval/approvalService';

const router = createAsyncRouter();

const decisionSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'edited_and_approved']),
  reviewerNotes: z.string().optional(),
  editedFields: z.record(z.unknown()).optional(),
});

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('approvals')
    .select('*, companies(id, name, trn)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(100);

  if (typeof req.query.status === 'string' && req.query.status) {
    query = query.eq('status', req.query.status);
  }

  const { data, error } = await query;
  assertNoDbError(error, 'List approvals');

  const approvals = (data || []).map((row) => ({
    _id: row.id,
    id: row.id,
    companyId: toCompanyRef(row.companies),
    module: row.module,
    entityType: row.entity_type,
    entityId: row.entity_id,
    actionType: row.action_type,
    title: row.title,
    summary: row.summary,
    requestedBy: row.requested_by,
    status: row.status,
    reviewerNotes: row.reviewer_notes ?? undefined,
    reviewedAt: row.reviewed_at ?? undefined,
    createdAt: row.created_at,
  }));

  res.json({ approvals });
});

router.post('/:id/decide', validateBody(decisionSchema), async (req: AuthRequest, res: Response) => {
  const body = req.body as z.infer<typeof decisionSchema>;
  const approval = await decideApproval({
    approvalId: String(req.params.id),
    decision: body.decision,
    admin: req.admin!,
    reviewerNotes: body.reviewerNotes,
    editedFields: body.editedFields,
    ipAddress: req.ip,
  });
  res.json({ approval });
});

export default router;
