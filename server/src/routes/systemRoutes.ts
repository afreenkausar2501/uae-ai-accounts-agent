import { Response } from 'express';
import { z } from 'zod';
import { createAsyncRouter } from '../utils/asyncRouter';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError } from '../db/mappers';
import { createPrivateSignedUrl, readStoredFileBuffer } from '../services/storageService';
import {
  authorizeBackupDownload,
  createDatabaseBackup,
  executeDatabaseRestore,
  getSystemInfrastructureStatus,
  listDatabaseBackups,
  previewDatabaseRestore,
  verifyBackupIntegrity,
} from '../services/backupService';
import {
  compareTaxRuleVersions,
  createTaxRuleDraft,
  createTaxRuleSchema,
  getModuleTaxRuleBindings,
  listTaxRuleVersions,
  restoreRuleVersionAsDraft,
  transitionTaxRuleStatus,
  updateTaxRuleDraft,
  updateTaxRuleSchema,
  validateRulePayloadWithDiff,
  validateTaxCalculationAgainstRule,
} from '../services/taxRuleService';
import { recordAudit } from '../services/auditService';

const router = createAsyncRouter();
const paramId = (req: AuthRequest): string => String(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id || '');

router.get('/supabase-status', async (_req: AuthRequest, res: Response) => {
  const status = await getSystemInfrastructureStatus();
  res.json({ supabase: status });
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
    .eq('id', paramId(req));

  assertNoDbError(error, 'Mark notification read');
  res.json({ ok: true });
});

// Immutable Audit Trail
router.get('/audit-logs', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(150);

  if (typeof req.query.module === 'string' && req.query.module.trim()) {
    query = query.eq('module', req.query.module.trim());
  }
  if (typeof req.query.action === 'string' && req.query.action.trim()) {
    query = query.eq('action', req.query.action.trim());
  }
  if (typeof req.query.status === 'string' && req.query.status.trim()) {
    query = query.eq('status', req.query.status.trim());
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
    previousValues: l.previous_values ?? null,
    newValues: l.new_values ?? null,
    status: l.status || 'success',
    requestId: l.request_id ?? null,
    ipAddress: l.ip_address ?? null,
    createdAt: l.created_at,
  }));
  res.json({ logs });
});

// Explicitly block and audit any attempt to modify or delete immutable audit logs
router.all(['/audit-logs/:id', '/audit-logs/*'], async (req: AuthRequest, res: Response) => {
  if (req.method !== 'GET') {
    await recordAudit({
      actorId: req.admin!.id,
      actorEmail: req.admin!.email,
      module: 'system',
      action: 'ATTEMPTED_AUDIT_LOG_MUTATION',
      entityType: 'AuditLog',
      entityId: paramId(req) || 'unknown',
      status: 'blocked',
      requestId: req.requestId,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
      details: { attemptedMethod: req.method },
    });
    res.status(403).json({ error: 'Audit logs are strictly immutable and cannot be edited or deleted.' });
    return;
  }
  res.status(405).json({ error: 'Method not allowed' });
});

// UAE Tax Rules Version Management
router.get('/tax-rules', async (_req: AuthRequest, res: Response) => {
  const payload = await listTaxRuleVersions();
  res.json(payload);
});

router.get('/tax-rules/module-bindings', async (_req: AuthRequest, res: Response) => {
  const bindings = await getModuleTaxRuleBindings();
  res.json(bindings);
});

router.get('/tax-rules/compare', async (req: AuthRequest, res: Response) => {
  const versionA = typeof req.query.versionA === 'string' ? req.query.versionA : '';
  const versionB = typeof req.query.versionB === 'string' ? req.query.versionB : '';
  if (!versionA || !versionB) {
    throw new AppError('Both versionA and versionB query parameters are required.', 400);
  }
  const comparison = await compareTaxRuleVersions(versionA, versionB);
  res.json({ comparison });
});

const validatePayloadSchema = z.object({
  rulesPayload: z.unknown(),
  compareAgainstVersionId: z.string().optional(),
  effectiveFrom: z.string().optional(),
  effectiveUntil: z.string().nullable().optional(),
  officialSourceReference: z.string().optional(),
});

router.post('/tax-rules/validate-payload', validateBody(validatePayloadSchema), async (req: AuthRequest, res: Response) => {
  const result = await validateRulePayloadWithDiff(req.body);
  res.json(result);
});

router.post('/tax-rules', validateBody(createTaxRuleSchema), async (req: AuthRequest, res: Response) => {
  const { ruleVersion: created, validation } = await createTaxRuleDraft(req.admin!, req.body);
  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'tax-rules',
    action: 'CREATE_TAX_RULE_VERSION',
    entityType: 'TaxRuleVersion',
    entityId: created.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent'),
    newValues: {
      version: created.version,
      parentVersion: created.parentVersion,
      effectiveFrom: created.effectiveFrom,
      effectiveUntil: created.effectiveUntil,
      approvalStatus: created.approvalStatus,
      officialSourceReference: created.officialSourceReference,
      rulesPayload: created.rulesPayload,
    },
  });
  res.status(201).json({ ruleVersion: created, validation });
});

router.put('/tax-rules/:id', validateBody(updateTaxRuleSchema), async (req: AuthRequest, res: Response) => {
  const { previous, updated, validation } = await updateTaxRuleDraft(paramId(req), req.body);
  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'tax-rules',
    action: 'UPDATE_TAX_RULE_VERSION',
    entityType: 'TaxRuleVersion',
    entityId: updated.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent'),
    previousValues: {
      approvalStatus: previous.approvalStatus,
      effectiveFrom: previous.effectiveFrom,
      effectiveUntil: previous.effectiveUntil,
      rulesPayload: previous.rulesPayload,
    },
    newValues: {
      approvalStatus: updated.approvalStatus,
      effectiveFrom: updated.effectiveFrom,
      effectiveUntil: updated.effectiveUntil,
      rulesPayload: updated.rulesPayload,
    },
  });
  res.json({ ruleVersion: updated, validation });
});

const restoreDraftSchema = z.object({
  newVersion: z.string().trim().min(4).max(64),
  changeSummary: z.string().trim().max(500).optional(),
});

router.post('/tax-rules/:id/restore-draft', validateBody(restoreDraftSchema), async (req: AuthRequest, res: Response) => {
  const { source, restoredDraft, validation } = await restoreRuleVersionAsDraft(paramId(req), req.admin!, req.body);
  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'tax-rules',
    action: 'RESTORE_TAX_RULE_AS_DRAFT',
    entityType: 'TaxRuleVersion',
    entityId: restoredDraft.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    previousValues: { sourceVersion: source.version, sourceStatus: source.approvalStatus },
    newValues: {
      version: restoredDraft.version,
      approvalStatus: restoredDraft.approvalStatus,
      restoredFromId: restoredDraft.restoredFromId,
    },
  });
  res.status(201).json({ ruleVersion: restoredDraft, validation });
});

router.post('/tax-rules/:id/submit-review', async (req: AuthRequest, res: Response) => {
  const { previous, updated } = await transitionTaxRuleStatus(paramId(req), req.admin!, 'submit_review');
  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'tax-rules',
    action: 'SUBMIT_TAX_RULE_REVIEW',
    entityType: 'TaxRuleVersion',
    entityId: updated.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    previousValues: { version: previous.version, approvalStatus: previous.approvalStatus },
    newValues: { version: updated.version, approvalStatus: updated.approvalStatus },
  });
  res.json({ ruleVersion: updated });
});

router.post('/tax-rules/:id/approve', async (req: AuthRequest, res: Response) => {
  const { previous, updated } = await transitionTaxRuleStatus(paramId(req), req.admin!, 'approve');
  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'tax-rules',
    action: 'APPROVE_TAX_RULE_VERSION',
    entityType: 'TaxRuleVersion',
    entityId: updated.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    previousValues: { version: previous.version, approvalStatus: previous.approvalStatus },
    newValues: {
      version: updated.version,
      approvalStatus: updated.approvalStatus,
      approvedBy: updated.approvedByEmail,
      approvedAt: updated.approvedAt,
    },
  });
  res.json({ ruleVersion: updated });
});

router.post('/tax-rules/:id/reject', async (req: AuthRequest, res: Response) => {
  const { previous, updated } = await transitionTaxRuleStatus(paramId(req), req.admin!, 'reject');
  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'tax-rules',
    action: 'REJECT_TAX_RULE_VERSION',
    entityType: 'TaxRuleVersion',
    entityId: updated.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    previousValues: { version: previous.version, approvalStatus: previous.approvalStatus },
    newValues: { version: updated.version, approvalStatus: updated.approvalStatus },
  });
  res.json({ ruleVersion: updated });
});

router.post('/tax-rules/:id/activate', async (req: AuthRequest, res: Response) => {
  const { previous, updated } = await transitionTaxRuleStatus(paramId(req), req.admin!, 'activate');
  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'tax-rules',
    action: 'ACTIVATE_TAX_RULE_VERSION',
    entityType: 'TaxRuleVersion',
    entityId: updated.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    previousValues: { version: previous.version, approvalStatus: previous.approvalStatus, isActive: previous.isActive },
    newValues: { version: updated.version, approvalStatus: updated.approvalStatus, isActive: updated.isActive },
  });
  res.json({ ruleVersion: updated });
});

const validateCalcSchema = z.object({
  ruleVersion: z.string().optional(),
  taxPeriodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  trailing12MonthsTaxableTurnoverAED: z.number().nonnegative().optional(),
  expectedNext30DaysTaxableTurnoverAED: z.number().nonnegative().optional(),
  accountingProfitAED: z.number().optional(),
  annualRevenueAED: z.number().nonnegative().optional(),
  nonDeductibleAddBacksAED: z.number().nonnegative().optional(),
  entertainmentExpensesAED: z.number().nonnegative().optional(),
  electSmallBusinessRelief: z.boolean().optional(),
});

router.post('/tax-rules/validate-calculation', validateBody(validateCalcSchema), async (req: AuthRequest, res: Response) => {
  const validation = await validateTaxCalculationAgainstRule(req.body);
  res.json({ validation });
});

// Secure file downloads (authorized Admin only + immutable audit trail)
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

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: doc.company_id || undefined,
    module: 'documents',
    action: 'ACCESS_SENSITIVE_DOCUMENT',
    entityType: 'GeneratedDocument',
    entityId: doc.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    details: { fileName: doc.file_name, bucket: doc.storage_bucket || 'local' },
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

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: doc.company_id || undefined,
    module: 'documents',
    action: 'GENERATE_DOCUMENT_SIGNED_URL',
    entityType: 'GeneratedDocument',
    entityId: doc.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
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

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: doc.company_id || undefined,
    module: 'documents',
    action: 'ACCESS_SENSITIVE_DOCUMENT',
    entityType: 'CompanyDocument',
    entityId: doc.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    details: { fileName: doc.file_name, bucket: doc.storage_bucket || 'local' },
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

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: asset.company_id || undefined,
    module: 'stamp-sign',
    action: 'ACCESS_SENSITIVE_STAMP_SIGNATURE',
    entityType: kind === 'company_signatures' ? 'CompanySignature' : 'CompanyStamp',
    entityId: asset.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
  });

  res.setHeader('Content-Type', asset.mime_type || 'image/png');
  res.send(fileBuffer);
});

// Database Backups (Supabase Storage private bucket: database-backups)
router.get('/backups', async (_req: AuthRequest, res: Response) => {
  const backups = await listDatabaseBackups();
  res.json({ backups });
});

router.post('/backups', async (req: AuthRequest, res: Response) => {
  try {
    const backup = await createDatabaseBackup(req.admin!, typeof req.body?.notes === 'string' ? req.body.notes : undefined);
    await recordAudit({
      actorId: req.admin!.id,
      actorEmail: req.admin!.email,
      module: 'backups',
      action: 'CREATE_DATABASE_BACKUP',
      entityType: 'DatabaseBackup',
      entityId: backup.id,
      status: 'success',
      requestId: req.requestId,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
      newValues: {
        fileName: backup.fileName,
        sizeBytes: backup.sizeBytes,
        checksumSha256: backup.checksumSha256,
        storageBucket: backup.storageBucket,
        backupStatus: backup.backupStatus,
      },
    });
    res.status(201).json({ backup });
  } catch (err) {
    await recordAudit({
      actorId: req.admin!.id,
      actorEmail: req.admin!.email,
      module: 'backups',
      action: 'CREATE_DATABASE_BACKUP',
      entityType: 'DatabaseBackup',
      status: 'failure',
      requestId: req.requestId,
      ipAddress: req.ip,
      details: { error: err instanceof Error ? err.message : String(err) },
    });
    throw err;
  }
});

router.post('/backups/:id/verify', async (req: AuthRequest, res: Response) => {
  const id = paramId(req);
  const result = await verifyBackupIntegrity(id);
  const passed =
    result.integrity.fileExists &&
    result.integrity.checksumValid &&
    result.integrity.jsonValid &&
    result.integrity.versionValid &&
    result.integrity.schemaValid;

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'backups',
    action: 'VERIFY_DATABASE_BACKUP',
    entityType: 'DatabaseBackup',
    entityId: id,
    status: passed ? 'success' : 'failure',
    requestId: req.requestId,
    ipAddress: req.ip,
    newValues: {
      backupStatus: result.backup.backupStatus,
      checksumValid: result.integrity.checksumValid,
      schemaValid: result.integrity.schemaValid,
      errors: result.integrity.errors,
    },
  });
  res.json(result);
});

router.get('/backups/:id/download', async (req: AuthRequest, res: Response) => {
  const { backup, signedUrl, buffer } = await authorizeBackupDownload(paramId(req));

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'backups',
    action: 'DOWNLOAD_DATABASE_BACKUP',
    entityType: 'DatabaseBackup',
    entityId: backup.id,
    status: 'success',
    requestId: req.requestId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent'),
    details: { fileName: backup.fileName, checksumSha256: backup.checksumSha256 },
  });

  if (req.query.stream === '1') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${backup.fileName}"`);
    res.send(buffer);
    return;
  }

  res.json({
    fileName: backup.fileName,
    sizeBytes: backup.sizeBytes,
    checksumSha256: backup.checksumSha256,
    signedUrl,
    downloadPath: `/api/system/backups/${backup.id}/download?stream=1`,
  });
});

router.post('/backups/:id/restore-preview', async (req: AuthRequest, res: Response) => {
  const id = paramId(req);
  const preview = await previewDatabaseRestore(id);
  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    module: 'backups',
    action: 'PREVIEW_DATABASE_RESTORE',
    entityType: 'DatabaseBackup',
    entityId: id,
    status: preview.canRestore ? 'success' : 'failure',
    requestId: req.requestId,
    ipAddress: req.ip,
    details: { fileName: preview.backup.fileName, canRestore: preview.canRestore, errors: preview.integrity.errors },
  });
  res.json({ preview });
});

const restoreSchema = z.object({
  confirmPhrase: z.string().min(1),
  confirmFileName: z.string().min(1),
});

router.post('/backups/:id/restore', validateBody(restoreSchema), async (req: AuthRequest, res: Response) => {
  const id = paramId(req);
  try {
    const result = await executeDatabaseRestore(id, req.admin!, req.body);
    await recordAudit({
      actorId: req.admin!.id,
      actorEmail: req.admin!.email,
      module: 'backups',
      action: 'RESTORE_DATABASE_BACKUP',
      entityType: 'DatabaseBackup',
      entityId: id,
      status: 'success',
      requestId: req.requestId,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
      previousValues: { preRestoreSafetyBackup: result.preRestoreBackup.fileName },
      newValues: {
        restoredFileName: result.restoredBackup.fileName,
        restoredCounts: result.restoredCounts,
      },
    });
    res.json(result);
  } catch (err) {
    await recordAudit({
      actorId: req.admin!.id,
      actorEmail: req.admin!.email,
      module: 'backups',
      action: 'RESTORE_DATABASE_BACKUP',
      entityType: 'DatabaseBackup',
      entityId: id,
      status: 'failure',
      requestId: req.requestId,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
      details: { error: err instanceof Error ? err.message : String(err) },
    });
    throw err;
  }
});

export default router;
