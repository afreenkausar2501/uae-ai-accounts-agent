import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin, getSupabaseStatus } from '../config/supabase';
import { assertNoDbError } from '../db/mappers';
import { createPrivateSignedUrl, readStoredFileBuffer } from '../services/storageService';
import { createDatabaseBackup, listDatabaseBackups } from '../services/backupService';
import { CURRENT_TAX_RULE_VERSION, UAE_TAX_RULES_REGISTRY } from '../config/uaeTaxRules';
import { recordAudit } from '../services/auditService';

const router = createAsyncRouter();

router.get('/supabase-status', (_req: AuthRequest, res: Response) => {
  res.json({ supabase: getSupabaseStatus() });
});

router.get('/notifications', async (_req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(50);

  assertNoDbError(error, 'List notifications');
  const notifications = (data || []).map((n) => ({
    _id: n.id,
    id: n.id,
    companyId: n.company_id ?? undefined,
    module: n.module,
    severity: n.severity,
    title: n.title,
    message: n.message,
    linkPath: n.link_path ?? undefined,
    isRead: Boolean(n.is_read),
    readAt: n.read_at ?? undefined,
    createdAt: n.created_at,
  }));
  const unreadCount = notifications.filter((n) => !n.isRead).length;
  res.json({ notifications, unreadCount });
});

router.patch('/notifications/:id/read', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from('notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('id', req.params.id);

  assertNoDbError(error, 'Mark notification read');
  res.json({ ok: true });
});

router.get('/audit-logs', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(150);
  if (typeof req.query.module === 'string' && req.query.module) {
    query = query.eq('module', req.query.module);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List audit logs');

  const logs = (data || []).map((l) => ({
    _id: l.id,
    id: l.id,
    actorId: l.actor_id,
    actorEmail: l.actor_email,
    companyId: l.company_id,
    module: l.module,
    action: l.action,
    entityType: l.entity_type,
    entityId: l.entity_id,
    details: l.details,
    createdAt: l.created_at,
  }));
  res.json({ logs });
});

router.get('/tax-rules', (_req: AuthRequest, res: Response) => {
  res.json({
    currentVersion: CURRENT_TAX_RULE_VERSION,
    versions: UAE_TAX_RULES_REGISTRY,
  });
});

// Secure file downloads (authorized Admin only) — supports private Supabase Storage buckets & local files
router.get('/files/generated/:id', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: doc, error } = await supabase
    .from('generated_documents')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();

  assertNoDbError(error, 'Fetch generated document');
  if (!doc) throw new AppError('Generated document not found', 404);

  const fileBuffer = await readStoredFileBuffer({
    filePath: doc.file_path,
    storageBucket: doc.storage_bucket || undefined,
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${doc.file_name}"`);
  res.send(fileBuffer);
});

router.get('/files/generated/:id/signed-url', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: doc, error } = await supabase
    .from('generated_documents')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(error, 'Fetch generated document');
  if (!doc) throw new AppError('Generated document not found', 404);

  const signedUrl = await createPrivateSignedUrl({
    filePath: doc.file_path,
    storageBucket: doc.storage_bucket || undefined,
  });
  res.json({ signedUrl });
});

router.get('/files/document/:id', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: doc, error } = await supabase
    .from('company_documents')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();

  assertNoDbError(error, 'Fetch company document');
  if (!doc) throw new AppError('Company document not found', 404);

  const fileBuffer = await readStoredFileBuffer({
    filePath: doc.file_path,
    storageBucket: doc.storage_bucket || undefined,
  });
  res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${doc.file_name}"`);
  res.send(fileBuffer);
});

router.get('/files/stamp/:id', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const kind = req.query.type === 'signature' ? 'company_signatures' : 'company_stamps';
  let { data: asset } = await supabase.from(kind).select('*').eq('id', req.params.id).is('deleted_at', null).maybeSingle();
  if (!asset) {
    const fallbackTable = kind === 'company_stamps' ? 'company_signatures' : 'company_stamps';
    const alt = await supabase.from(fallbackTable).select('*').eq('id', req.params.id).is('deleted_at', null).maybeSingle();
    asset = alt.data;
  }
  if (!asset) throw new AppError('Stamp/signature asset not found', 404);

  const fileBuffer = await readStoredFileBuffer({
    filePath: asset.file_path,
    storageBucket: asset.storage_bucket || undefined,
  });
  res.setHeader('Content-Type', asset.mime_type || 'image/png');
  res.send(fileBuffer);
});

router.get('/backups', (_req: AuthRequest, res: Response) => {
  res.json({ backups: listDatabaseBackups() });
});

router.post('/backups', async (req: AuthRequest, res: Response) => {
  const backup = await createDatabaseBackup();
  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'system',
    action: 'CREATE_DATABASE_BACKUP',
    entityType: 'Backup',
    entityId: backup.fileName,
    ipAddress: req.ip,
  });
  res.status(201).json({ backup });
});

export default router;
