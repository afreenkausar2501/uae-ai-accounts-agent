import fs from 'fs';
import path from 'path';
import { env } from '../config/env';
import { getSupabaseAdmin } from '../config/supabase';
import { ensureStorageDirectories } from '../middleware/upload';

export interface BackupSummary {
  fileName: string;
  createdAt: string;
  collectionsExported: number;
  sizeBytes: number;
}

const ALL_TABLES = [
  'admins',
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

export async function createDatabaseBackup(): Promise<BackupSummary> {
  ensureStorageDirectories();
  const supabase = getSupabaseAdmin();
  const snapshot: Record<string, unknown[]> = {};

  for (const table of ALL_TABLES) {
    const { data, error } = await supabase.from(table).select('*');
    if (error) {
      throw new Error(`Backup export failed on table "${table}": ${error.message}`);
    }
    snapshot[table] = data || [];
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `uae-accounts-supabase-backup-${timestamp}.json`;
  const targetPath = path.join(env.backupsDir, fileName);
  const payload = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      databaseEngine: 'supabase-postgresql',
      tableCount: ALL_TABLES.length,
      data: snapshot,
    },
    null,
    2
  );

  fs.writeFileSync(targetPath, payload, 'utf8');
  const stats = fs.statSync(targetPath);

  return {
    fileName,
    createdAt: new Date().toISOString(),
    collectionsExported: ALL_TABLES.length,
    sizeBytes: stats.size,
  };
}

export function listDatabaseBackups(): BackupSummary[] {
  ensureStorageDirectories();
  const files = fs.readdirSync(env.backupsDir).filter((f) => f.endsWith('.json'));
  return files
    .map((fileName) => {
      const fullPath = path.join(env.backupsDir, fileName);
      const stats = fs.statSync(fullPath);
      return {
        fileName,
        createdAt: stats.mtime.toISOString(),
        collectionsExported: 0,
        sizeBytes: stats.size,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
