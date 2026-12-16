import crypto from 'crypto';
import { env } from '../config/env';
import { getSupabaseAdmin, getSupabaseStatus, verifySupabaseConnection } from '../config/supabase';
import { AppError } from '../middleware/errorHandler';
import { IAdmin } from '../types/models';

export const BACKUP_FORMAT_VERSION = '2.0';

export const BACKUP_TABLES_IN_ORDER = [
  'admins',
  'tax_rule_versions',
  'companies',
  'company_documents',
  'company_stamps',
  'company_signatures',
  'generated_documents',
  'financial_records',
  'customers',
  'suppliers',
  'bank_statements',
  'bank_transactions',
  'reconciliations',
  'reconciliation_matches',
  'invoices',
  'invoice_items',
  'vat_declarations',
  'vat_registrations',
  'vat_filing_reviews',
  'corporate_tax_registrations',
  'corporate_tax_filing_reviews',
  'compliance_records',
  'compliance_tasks',
  'fta_reconsideration_letters',
  'deregistrations',
  'deregistration_declarations',
  'approvals',
  'ai_conversations',
  'ai_messages',
  'ai_actions',
  'notifications',
  'audit_logs',
] as const;

export const REQUIRED_RESTORE_TABLES = [
  'admins',
  'companies',
  'financial_records',
  'invoices',
  'company_documents',
  'audit_logs',
] as const;

export interface BackupStorageHealth {
  configured: boolean;
  verified: boolean;
  provider: 'supabase-storage' | 'disconnected';
  bucket: string;
  isPrivate: boolean;
  status: 'Connected' | 'Disconnected' | 'Verification Required';
  message: string;
  error?: string;
}

export interface BackupRecord {
  id: string;
  backupCode: string;
  fileName: string;
  sizeBytes: number;
  checksumSha256: string;
  backupStatus: 'uploading' | 'completed' | 'failed' | 'verified' | 'verification_failed';
  databaseProvider: string;
  storageProvider: string;
  storageBucket: string;
  storagePath: string;
  backupVersion: string;
  collectionsExported: number;
  totalRows: number;
  tableCounts: Record<string, number>;
  createdByEmail: string;
  verifiedAt?: string | null;
  lastRestoredAt?: string | null;
  notes?: string | null;
  storageObjectPresent?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface BackupIntegrityReport {
  backupId: string;
  fileName: string;
  fileExists: boolean;
  checksumValid: boolean;
  expectedChecksum: string;
  actualChecksum: string;
  jsonValid: boolean;
  versionValid: boolean;
  backupVersion: string;
  schemaValid: boolean;
  missingTables: string[];
  tableCounts: Record<string, number>;
  totalRows: number;
  verifiedAt: string;
  errors: string[];
}

export interface RestorePreviewReport {
  backup: BackupRecord;
  integrity: BackupIntegrityReport;
  tableComparison: Array<{
    table: string;
    backupRows: number;
    currentRows: number;
  }>;
  canRestore: boolean;
  requiredConfirmPhrase: string;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function mapBackupRow(row: Record<string, any>, presentPaths?: Set<string>): BackupRecord {
  const storagePath = String(row.storage_path || '');
  return {
    id: row.id,
    backupCode: row.backup_code,
    fileName: row.file_name,
    sizeBytes: Number(row.file_size || 0),
    checksumSha256: row.checksum_sha256,
    backupStatus: row.backup_status,
    databaseProvider: row.database_provider,
    storageProvider: row.storage_provider,
    storageBucket: row.storage_bucket,
    storagePath,
    backupVersion: row.backup_version,
    collectionsExported: Number(row.table_count || 0),
    totalRows: Number(row.total_rows || 0),
    tableCounts: (row.table_counts || {}) as Record<string, number>,
    createdByEmail: row.created_by_email,
    verifiedAt: row.verified_at ?? null,
    lastRestoredAt: row.last_restored_at ?? null,
    notes: row.notes ?? null,
    storageObjectPresent: presentPaths ? presentPaths.has(row.file_name) || presentPaths.has(storagePath) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Verifies live access to the private `database-backups` bucket on Supabase Storage.
 * Never claims Supabase Storage is configured/connected unless bucket lookup + list permissions pass.
 */
export async function verifyBackupStorageHealth(): Promise<BackupStorageHealth> {
  const supaStatus = getSupabaseStatus();
  const bucket = env.supabaseBuckets.backups;

  if (!supaStatus.configured) {
    return {
      configured: false,
      verified: false,
      provider: 'disconnected',
      bucket,
      isPrivate: false,
      status: 'Disconnected',
      message: 'Supabase URL or service role credentials missing.',
      error: supaStatus.message,
    };
  }

  try {
    const supabase = getSupabaseAdmin();
    let bucketInfo: { id?: string; public?: boolean } | null = null;

    const getRes = await supabase.storage.getBucket(bucket);
    if (getRes.error || !getRes.data) {
      const msg = (getRes.error?.message || '').toLowerCase();
      if (msg.includes('not found') || msg.includes('does not exist')) {
        const created = await supabase.storage.createBucket(bucket, {
          public: false,
          fileSizeLimit: 52428800,
        });
        if (created.error || !created.data) {
          return {
            configured: true,
            verified: false,
            provider: 'disconnected',
            bucket,
            isPrivate: false,
            status: 'Verification Required',
            message: `Private bucket "${bucket}" does not exist and could not be created automatically.`,
            error: created.error?.message || 'Bucket creation failed',
          };
        }
        bucketInfo = created.data as { id?: string; public?: boolean };
      } else {
        return {
          configured: true,
          verified: false,
          provider: 'disconnected',
          bucket,
          isPrivate: false,
          status: 'Disconnected',
          message: `Unable to inspect Supabase Storage bucket "${bucket}".`,
          error: getRes.error?.message || 'Bucket check failed',
        };
      }
    } else {
      bucketInfo = getRes.data as { id?: string; public?: boolean };
    }

    if (bucketInfo?.public) {
      const upd = await supabase.storage.updateBucket(bucket, { public: false });
      if (upd.error) {
        return {
          configured: true,
          verified: false,
          provider: 'supabase-storage',
          bucket,
          isPrivate: false,
          status: 'Verification Required',
          message: `Bucket "${bucket}" is public and could not be locked down automatically.`,
          error: upd.error.message,
        };
      }
    }

    const listCheck = await supabase.storage.from(bucket).list('backups', { limit: 1 });
    if (listCheck.error) {
      return {
        configured: true,
        verified: false,
        provider: 'disconnected',
        bucket,
        isPrivate: !bucketInfo?.public,
        status: 'Verification Required',
        message: `Supabase Storage permission check failed on bucket "${bucket}".`,
        error: listCheck.error.message,
      };
    }

    return {
      configured: true,
      verified: true,
      provider: 'supabase-storage',
      bucket,
      isPrivate: true,
      status: 'Connected',
      message: `Private Supabase Storage bucket "${bucket}" verified and ready.`,
    };
  } catch (err) {
    return {
      configured: true,
      verified: false,
      provider: 'disconnected',
      bucket,
      isPrivate: false,
      status: 'Disconnected',
      message: 'Supabase Storage health check failed.',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getSystemInfrastructureStatus() {
  const staticStatus = getSupabaseStatus();
  const [dbHealth, backupStorage] = await Promise.all([
    verifySupabaseConnection(),
    verifyBackupStorageHealth(),
  ]);

  return {
    ...staticStatus,
    database: {
      provider: 'supabase-postgresql',
      connected: dbHealth.connected,
      status: dbHealth.connected ? ('Connected' as const) : ('Disconnected' as const),
      error: dbHealth.error,
    },
    backupStorage,
    storageProvider: backupStorage.verified ? 'supabase-storage' : env.storageDriver,
  };
}

async function fetchAllTableRows(table: string): Promise<Record<string, unknown>[]> {
  const supabase = getSupabaseAdmin();
  const allRows: Record<string, unknown>[] = [];
  const pageSize = 1000;
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .range(offset, offset + pageSize - 1);

    if (error) {
      throw new AppError(`Backup export failed on table "${table}": ${error.message}`, 500);
    }
    const batch = (data || []) as Record<string, unknown>[];
    allRows.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }

  return allRows;
}

export async function createDatabaseBackup(admin: Pick<IAdmin, 'id' | 'email'>, notes?: string): Promise<BackupRecord> {
  const storageHealth = await verifyBackupStorageHealth();
  if (!storageHealth.verified) {
    throw new AppError(
      `Supabase Storage bucket "${storageHealth.bucket}" is not ready for backups: ${storageHealth.error || storageHealth.message}`,
      503
    );
  }

  const supabase = getSupabaseAdmin();
  const snapshot: Record<string, unknown[]> = {};
  const tableCounts: Record<string, number> = {};
  let totalRows = 0;

  for (const table of BACKUP_TABLES_IN_ORDER) {
    const rows = await fetchAllTableRows(table);
    snapshot[table] = rows;
    tableCounts[table] = rows.length;
    totalRows += rows.length;
  }

  const nowIso = new Date().toISOString();
  const tsSlug = nowIso.replace(/[:.]/g, '-');
  const randomSuffix = crypto.randomBytes(3).toString('hex');
  const backupCode = `BKP-${nowIso.slice(0, 10).replace(/-/g, '')}-${randomSuffix.toUpperCase()}`;
  const fileName = `uae-accounts-supabase-backup-${tsSlug}-${randomSuffix}.json`;
  const storagePath = `backups/${fileName}`;

  const payloadObject = {
    metadata: {
      backupCode,
      fileName,
      createdAt: nowIso,
      databaseProvider: 'supabase-postgresql',
      storageProvider: 'supabase-storage',
      storageBucket: storageHealth.bucket,
      backupVersion: BACKUP_FORMAT_VERSION,
      createdBy: admin.email,
      tableCount: BACKUP_TABLES_IN_ORDER.length,
      totalRows,
      tableCounts,
    },
    data: snapshot,
  };

  const payloadBuffer = Buffer.from(JSON.stringify(payloadObject, null, 2), 'utf8');
  const checksumSha256 = sha256Hex(payloadBuffer);

  // Save initial 'uploading' metadata row (unique file_name prevents duplicate records)
  const { data: insertedRow, error: insertErr } = await supabase
    .from('database_backups')
    .insert({
      backup_code: backupCode,
      file_name: fileName,
      file_size: payloadBuffer.length,
      checksum_sha256: checksumSha256,
      backup_status: 'uploading',
      database_provider: 'supabase-postgresql',
      storage_provider: 'supabase-storage',
      storage_bucket: storageHealth.bucket,
      storage_path: storagePath,
      backup_version: BACKUP_FORMAT_VERSION,
      table_count: BACKUP_TABLES_IN_ORDER.length,
      total_rows: totalRows,
      table_counts: tableCounts,
      created_by: admin.id,
      created_by_email: admin.email,
      notes: notes || null,
    })
    .select('*')
    .single();

  if (insertErr || !insertedRow) {
    throw new AppError(`Failed to initialize backup metadata record: ${insertErr?.message || 'Unknown DB error'}`, 500);
  }

  // Upload JSON backup file to private Supabase Storage bucket
  const uploadRes = await supabase.storage
    .from(storageHealth.bucket)
    .upload(storagePath, payloadBuffer, {
      contentType: 'application/json',
      upsert: false,
    });

  if (uploadRes.error) {
    await supabase
      .from('database_backups')
      .update({
        backup_status: 'failed',
        notes: `Upload failed: ${uploadRes.error.message}`,
      })
      .eq('id', insertedRow.id);
    throw new AppError(`Supabase Storage backup upload failed: ${uploadRes.error.message}`, 502);
  }

  // Verify uploaded object immediately by downloading and verifying byte count + SHA-256 checksum
  const verifyRes = await supabase.storage.from(storageHealth.bucket).download(storagePath);
  if (verifyRes.error || !verifyRes.data) {
    await supabase
      .from('database_backups')
      .update({
        backup_status: 'failed',
        notes: `Upload verification download failed: ${verifyRes.error?.message || 'Missing object'}`,
      })
      .eq('id', insertedRow.id);
    throw new AppError(
      `Backup uploaded but post-upload verification failed: ${verifyRes.error?.message || 'Missing object'}`,
      502
    );
  }

  const downloadedBuf = Buffer.from(await verifyRes.data.arrayBuffer());
  const downloadedChecksum = sha256Hex(downloadedBuf);

  if (downloadedBuf.length !== payloadBuffer.length || downloadedChecksum !== checksumSha256) {
    await supabase
      .from('database_backups')
      .update({
        backup_status: 'verification_failed',
        notes: `Checksum mismatch after upload (expected ${checksumSha256}, got ${downloadedChecksum})`,
      })
      .eq('id', insertedRow.id);
    throw new AppError('Backup upload verification failed: SHA-256 checksum mismatch', 500);
  }

  const verifiedAt = new Date().toISOString();
  const { data: finalizedRow, error: finalizeErr } = await supabase
    .from('database_backups')
    .update({
      backup_status: 'completed',
      verified_at: verifiedAt,
    })
    .eq('id', insertedRow.id)
    .select('*')
    .single();

  if (finalizeErr || !finalizedRow) {
    throw new AppError(`Failed to finalize verified backup metadata: ${finalizeErr?.message || 'Unknown error'}`, 500);
  }

  return mapBackupRow(finalizedRow, new Set([fileName, storagePath]));
}

export async function listDatabaseBackups(): Promise<BackupRecord[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('database_backups')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) {
    throw new AppError(`Failed to load database backups: ${error.message}`, 500);
  }

  const presentNames = new Set<string>();
  const storageList = await supabase.storage.from(env.supabaseBuckets.backups).list('backups', { limit: 200 });
  if (!storageList.error && Array.isArray(storageList.data)) {
    for (const item of storageList.data) {
      if (item.name) {
        presentNames.add(item.name);
        presentNames.add(`backups/${item.name}`);
      }
    }
  }

  return (data || []).map((row) => mapBackupRow(row, presentNames));
}

async function loadAndInspectBackupInternal(backupId: string): Promise<{
  backup: BackupRecord;
  rawRow: Record<string, any>;
  buffer: Buffer | null;
  parsed: { metadata?: Record<string, any>; data?: Record<string, unknown[]> } | null;
  report: BackupIntegrityReport;
}> {
  const supabase = getSupabaseAdmin();
  const { data: row, error } = await supabase.from('database_backups').select('*').eq('id', backupId).maybeSingle();
  if (error) throw new AppError(`Failed to fetch backup metadata: ${error.message}`, 500);
  if (!row) throw new AppError('Backup record not found', 404);

  const errors: string[] = [];
  let fileExists = false;
  let actualChecksum = '';
  let jsonValid = false;
  let versionValid = false;
  let backupVersion = String(row.backup_version || '');
  let schemaValid = false;
  const missingTables: string[] = [];
  const tableCounts: Record<string, number> = {};
  let totalRows = 0;
  let buffer: Buffer | null = null;
  let parsed: { metadata?: Record<string, any>; data?: Record<string, unknown[]> } | null = null;

  const dl = await supabase.storage.from(row.storage_bucket).download(row.storage_path);
  if (dl.error || !dl.data) {
    errors.push(`Backup object missing in Supabase Storage: ${dl.error?.message || 'Not found'}`);
  } else {
    fileExists = true;
    buffer = Buffer.from(await dl.data.arrayBuffer());
    actualChecksum = sha256Hex(buffer);

    if (actualChecksum !== row.checksum_sha256) {
      errors.push(`SHA-256 checksum mismatch (expected ${row.checksum_sha256.slice(0, 12)}..., actual ${actualChecksum.slice(0, 12)}...)`);
    }

    try {
      const obj = JSON.parse(buffer.toString('utf8'));
      if (obj && typeof obj === 'object' && obj.data && typeof obj.data === 'object') {
        parsed = obj;
        jsonValid = true;
        backupVersion = String(obj.metadata?.backupVersion || row.backup_version || '');
        versionValid = backupVersion === BACKUP_FORMAT_VERSION;
        if (!versionValid) {
          errors.push(`Unsupported backup version "${backupVersion}" (expected "${BACKUP_FORMAT_VERSION}")`);
        }

        for (const reqTable of REQUIRED_RESTORE_TABLES) {
          if (!Array.isArray(obj.data[reqTable])) {
            missingTables.push(reqTable);
          }
        }
        schemaValid = missingTables.length === 0;
        if (!schemaValid) {
          errors.push(`Backup JSON missing required tables: ${missingTables.join(', ')}`);
        }

        for (const [tbl, rows] of Object.entries(obj.data)) {
          const count = Array.isArray(rows) ? rows.length : 0;
          tableCounts[tbl] = count;
          totalRows += count;
        }
      } else {
        errors.push('Backup JSON structure is missing required "data" payload object');
      }
    } catch (parseErr) {
      errors.push(`Invalid JSON format: ${parseErr instanceof Error ? parseErr.message : 'Parse error'}`);
    }
  }

  const checksumValid = Boolean(fileExists && actualChecksum === row.checksum_sha256);
  const report: BackupIntegrityReport = {
    backupId: row.id,
    fileName: row.file_name,
    fileExists,
    checksumValid,
    expectedChecksum: row.checksum_sha256,
    actualChecksum,
    jsonValid,
    versionValid,
    backupVersion,
    schemaValid,
    missingTables,
    tableCounts,
    totalRows,
    verifiedAt: new Date().toISOString(),
    errors,
  };

  return {
    backup: mapBackupRow(row, fileExists ? new Set([row.file_name, row.storage_path]) : new Set()),
    rawRow: row,
    buffer,
    parsed,
    report,
  };
}

export async function verifyBackupIntegrity(backupId: string): Promise<{
  backup: BackupRecord;
  integrity: BackupIntegrityReport;
}> {
  const supabase = getSupabaseAdmin();
  const { report, rawRow } = await loadAndInspectBackupInternal(backupId);
  const allValid = report.fileExists && report.checksumValid && report.jsonValid && report.versionValid && report.schemaValid;

  const { data: updated, error } = await supabase
    .from('database_backups')
    .update({
      backup_status: allValid ? 'verified' : 'verification_failed',
      verified_at: report.verifiedAt,
    })
    .eq('id', rawRow.id)
    .select('*')
    .single();

  if (error || !updated) {
    throw new AppError(`Failed to update backup verification status: ${error?.message || 'Unknown error'}`, 500);
  }

  return {
    backup: mapBackupRow(updated, report.fileExists ? new Set([rawRow.file_name, rawRow.storage_path]) : new Set()),
    integrity: report,
  };
}

export async function authorizeBackupDownload(backupId: string): Promise<{
  backup: BackupRecord;
  signedUrl: string | null;
  buffer: Buffer;
}> {
  const { backup, buffer, report } = await loadAndInspectBackupInternal(backupId);
  if (!report.fileExists || !buffer) {
    throw new AppError('Backup file was not found in Supabase Storage', 404);
  }
  if (!report.checksumValid) {
    throw new AppError('Backup checksum verification failed; download blocked for integrity safety', 409);
  }

  const supabase = getSupabaseAdmin();
  const signedRes = await supabase.storage
    .from(backup.storageBucket)
    .createSignedUrl(backup.storagePath, Math.min(env.supabaseSignedUrlTtlSeconds, 300));

  return {
    backup,
    signedUrl: signedRes.error ? null : signedRes.data?.signedUrl || null,
    buffer,
  };
}

export async function previewDatabaseRestore(backupId: string): Promise<RestorePreviewReport> {
  const { backup, parsed, report } = await loadAndInspectBackupInternal(backupId);
  const supabase = getSupabaseAdmin();

  const tableComparison: RestorePreviewReport['tableComparison'] = [];
  for (const tbl of BACKUP_TABLES_IN_ORDER) {
    const backupRows = parsed?.data && Array.isArray(parsed.data[tbl]) ? parsed.data[tbl].length : 0;
    const { count } = await supabase.from(tbl).select('id', { count: 'exact', head: true });
    tableComparison.push({
      table: tbl,
      backupRows,
      currentRows: count || 0,
    });
  }

  const canRestore = Boolean(
    report.fileExists && report.checksumValid && report.jsonValid && report.versionValid && report.schemaValid
  );

  return {
    backup,
    integrity: report,
    tableComparison,
    canRestore,
    requiredConfirmPhrase: 'CONFIRM RESTORE',
  };
}

export async function executeDatabaseRestore(
  backupId: string,
  admin: Pick<IAdmin, 'id' | 'email'>,
  confirmation: { confirmPhrase: string; confirmFileName: string }
): Promise<{
  restoredBackup: BackupRecord;
  preRestoreBackup: BackupRecord;
  restoredCounts: Record<string, number>;
}> {
  const { backup, parsed, report } = await loadAndInspectBackupInternal(backupId);

  if (confirmation.confirmPhrase.trim() !== 'CONFIRM RESTORE') {
    throw new AppError('Explicit confirmation phrase "CONFIRM RESTORE" is required.', 400);
  }
  if (confirmation.confirmFileName.trim() !== backup.fileName) {
    throw new AppError('Confirmation file name does not match the selected backup.', 400);
  }
  if (!report.fileExists || !report.checksumValid || !report.jsonValid || !report.versionValid || !report.schemaValid || !parsed?.data) {
    throw new AppError(`Backup failed pre-restore verification: ${report.errors.join('; ')}`, 400);
  }

  // Always create a verified pre-restore safety backup in Supabase Storage BEFORE touching live data
  const preRestoreBackup = await createDatabaseBackup(
    admin,
    `Automatic pre-restore safety backup prior to restoring ${backup.fileName}`
  );

  const supabase = getSupabaseAdmin();
  const { data: rpcData, error: rpcErr } = await supabase.rpc('restore_database_snapshot', {
    p_snapshot: parsed.data,
  });

  if (rpcErr) {
    throw new AppError(
      `Database restore failed and was safely rolled back (existing data preserved; pre-restore backup ${preRestoreBackup.fileName} saved): ${rpcErr.message}`,
      500
    );
  }

  const restoredAt = new Date().toISOString();
  const { data: updatedRow } = await supabase
    .from('database_backups')
    .update({ last_restored_at: restoredAt, backup_status: 'verified', verified_at: restoredAt })
    .eq('id', backup.id)
    .select('*')
    .maybeSingle();

  return {
    restoredBackup: updatedRow ? mapBackupRow(updatedRow) : { ...backup, lastRestoredAt: restoredAt },
    preRestoreBackup,
    restoredCounts: ((rpcData as { restoredCounts?: Record<string, number> } | null)?.restoredCounts || {}) as Record<
      string,
      number
    >,
  };
}
