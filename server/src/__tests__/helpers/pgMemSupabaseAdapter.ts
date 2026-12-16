import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { newDb, DataType } from 'pg-mem';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * In-memory PostgreSQL test adapter backed by pg-mem executing the real Supabase SQL schema migration.
 * Used exclusively in NODE_ENV=test when no live Supabase instance is configured.
 */
export function createPgMemSupabaseClient(): { client: SupabaseClient; pgDb: ReturnType<typeof newDb> } {
  const pgDb = newDb({ autoCreateForeignKeyIndices: true });

  pgDb.public.registerFunction({
    name: 'gen_random_uuid',
    returns: DataType.uuid,
    impure: true,
    implementation: () => crypto.randomUUID(),
  });

  // Load schema DDLs (strip plpgsql DO blocks, RLS policies, storage DDL & trigger boilerplate unsupported by pg-mem)
  const sanitizeForPgMem = (sql: string) =>
    sql
      .replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '')
      .replace(/CREATE OR REPLACE FUNCTION[\s\S]*?\$\$[\s\S]*?\$\$(?:\s*LANGUAGE\s+\w+)?;?/gi, '')
      .replace(/DO \$\$[\s\S]*?END \$\$;/gi, '')
      .replace(/DROP TRIGGER IF EXISTS[^;]*;/gi, '')
      .replace(/CREATE TRIGGER[^;]*EXECUTE FUNCTION[^;]*;/gi, '')
      .replace(/ALTER TABLE[^;]*ENABLE ROW LEVEL SECURITY;/gi, '')
      .replace(/DROP POLICY IF EXISTS[^;]*;/gi, '')
      .replace(/CREATE POLICY[^;]*;/gi, '')
      .replace(/INSERT INTO storage\.buckets[^;]*;/gi, '')
      .replace(/CREATE UNIQUE INDEX IF NOT EXISTS idx_tax_rule_versions_single_active[^;]*;/gi, '')
      .replace(/::jsonb/gi, '');

  const schemaPath = path.resolve(__dirname, '../../../../supabase/migrations/202612140001_initial_schema.sql');
  const rawSql = fs.readFileSync(schemaPath, 'utf8');
  pgDb.public.none(sanitizeForPgMem(rawSql));

  const mig0004Path = path.resolve(__dirname, '../../../../supabase/migrations/202612160004_backups_tax_rules_audit.sql');
  if (fs.existsSync(mig0004Path)) {
    const clean0004 = sanitizeForPgMem(fs.readFileSync(mig0004Path, 'utf8')).replace(/\^100\\\\\\\\d\{12\}\$/g, '^100\\\\d{12}$');
    pgDb.public.none(clean0004);
  }

  const mig0006Path = path.resolve(__dirname, '../../../../supabase/migrations/202612160006_fix_trn_pattern_and_history.sql');
  if (fs.existsSync(mig0006Path)) {
    // Strip jsonb_set update unsupported by pg-mem while applying ALTER TABLE lineage columns
    const clean0006 = sanitizeForPgMem(fs.readFileSync(mig0006Path, 'utf8')).replace(
      /UPDATE public\.tax_rule_versions\s+SET rules_payload[\s\S]*?;/gi,
      ''
    );
    pgDb.public.none(clean0006);
  }

  const JSONB_COLS = new Set([
    'entry_history',
    'history',
    'document_checklist',
    'checklist',
    'discrepancies',
    'tax_adjustments',
    'business_details',
    'return_data',
    'accounting_computed',
    'extracted_fields',
    'extracted_data',
    'suggested_fields',
    'payload_snapshot',
    'details',
    'rules_payload',
    'table_counts',
    'previous_values',
    'new_values',
  ]);

  const formatParam = (val: unknown, colName?: string): string => {
    if (val === null || val === undefined) return 'NULL';
    if (typeof val === 'number') return String(val);
    if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
    if (Array.isArray(val)) {
      const isJsonb = (colName && JSONB_COLS.has(colName)) || val.some((v) => typeof v === 'object' && v !== null);
      if (isJsonb) {
        return `'${JSON.stringify(val).replace(/'/g, "''")}'`;
      }
      if (val.length === 0) return "'{}'";
      const items = val.map((v) => `"${String(v).replace(/"/g, '\\"')}"`).join(',');
      return `'{${items}}'`;
    }
    if (val instanceof Date) {
      return `'${val.toISOString()}'`;
    }
    if (typeof val === 'object') {
      return `'${JSON.stringify(val).replace(/'/g, "''")}'`;
    }
    return `'${String(val).replace(/'/g, "''")}'`;
  };

  const runSql = (sql: string, params: unknown[] = [], colNames: string[] = []) => {
    const interpolated = sql.replace(/\$(\d+)/g, (_m, n) => {
      const idx = Number(n) - 1;
      return formatParam(params[idx], colNames[idx]);
    });
    return pgDb.public.many(interpolated);
  };

  class QueryBuilder {
    private table: string;
    private op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
    private selectExpr = '*';
    private selectOpts: { count?: string; head?: boolean } = {};
    private payload: Record<string, unknown> | Record<string, unknown>[] | null = null;
    private filters: string[] = [];
    private orderClause = '';
    private limitVal: number | null = null;
    private rangeVal: [number, number] | null = null;
    private singleMode: 'none' | 'single' | 'maybeSingle' = 'none';

    constructor(table: string) {
      this.table = table;
    }

    select(expr = '*', opts: { count?: string; head?: boolean } = {}) {
      if (this.op === 'select') {
        this.selectExpr = expr;
        this.selectOpts = opts;
      } else {
        this.selectExpr = expr;
      }
      return this;
    }

    insert(rows: Record<string, unknown> | Record<string, unknown>[]) {
      this.op = 'insert';
      this.payload = rows;
      return this;
    }

    upsert(rows: Record<string, unknown> | Record<string, unknown>[], _opts?: unknown) {
      this.op = 'upsert';
      this.payload = rows;
      return this;
    }

    update(row: Record<string, unknown>) {
      this.op = 'update';
      this.payload = row;
      return this;
    }

    delete() {
      this.op = 'delete';
      return this;
    }

    private fmtVal(v: unknown): string {
      if (v === null || v === undefined) return 'NULL';
      if (typeof v === 'number') return String(v);
      if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
      return `'${String(v).replace(/'/g, "''")}'`;
    }

    eq(col: string, val: unknown) {
      this.filters.push(`${col} = ${this.fmtVal(val)}`);
      return this;
    }

    neq(col: string, val: unknown) {
      this.filters.push(`${col} <> ${this.fmtVal(val)}`);
      return this;
    }

    is(col: string, val: null | boolean) {
      if (val === null) this.filters.push(`${col} IS NULL`);
      else this.filters.push(`${col} IS ${val ? 'TRUE' : 'FALSE'}`);
      return this;
    }

    in(col: string, vals: unknown[]) {
      if (vals.length === 0) {
        this.filters.push('1 = 0');
      } else {
        this.filters.push(`${col} IN (${vals.map((v) => this.fmtVal(v)).join(', ')})`);
      }
      return this;
    }

    lt(col: string, val: unknown) {
      this.filters.push(`${col} < ${this.fmtVal(val)}`);
      return this;
    }

    gte(col: string, val: unknown) {
      this.filters.push(`${col} >= ${this.fmtVal(val)}`);
      return this;
    }

    lte(col: string, val: unknown) {
      this.filters.push(`${col} <= ${this.fmtVal(val)}`);
      return this;
    }

    ilike(col: string, val: string) {
      const clean = String(val).replace(/^%|%$/g, '').replace(/'/g, "''");
      this.filters.push(`LOWER(COALESCE(${col}, '')) LIKE LOWER('%${clean}%')`);
      return this;
    }

    or(expr: string) {
      const parts = expr.split(',').map((p) => {
        const [col, op, ...rest] = p.split('.');
        const val = rest.join('.');
        if (op === 'ilike') {
          const clean = val.replace(/^%|%$/g, '').replace(/'/g, "''");
          return `LOWER(COALESCE(${col}, '')) LIKE LOWER('%${clean}%')`;
        }
        if (op === 'eq') {
          return `${col} = ${this.fmtVal(val)}`;
        }
        return '1=1';
      });
      this.filters.push(`(${parts.join(' OR ')})`);
      return this;
    }

    order(col: string, opts?: { ascending?: boolean }) {
      this.orderClause = `ORDER BY ${col} ${opts?.ascending === false ? 'DESC' : 'ASC'}`;
      return this;
    }

    limit(n: number) {
      this.limitVal = n;
      return this;
    }

    range(from: number, to: number) {
      this.rangeVal = [from, to];
      return this;
    }

    single() {
      this.singleMode = 'single';
      return this;
    }

    maybeSingle() {
      this.singleMode = 'maybeSingle';
      return this;
    }

    private attachRelations(rows: Record<string, any>[]): Record<string, any>[] {
      if (!this.selectExpr || this.selectExpr === '*') return rows;
      const relations = ['companies', 'bank_statements', 'financial_records', 'invoice_items', 'ai_messages'];
      for (const rel of relations) {
        if (!this.selectExpr.includes(`${rel}(`)) continue;
        for (const row of rows) {
          if (rel === 'companies' && row.company_id) {
            const found = runSql(`SELECT * FROM public.companies WHERE id = $1`, [row.company_id]);
            row.companies = found[0] || null;
          } else if (rel === 'bank_statements' && row.statement_id) {
            const found = runSql(`SELECT * FROM public.bank_statements WHERE id = $1`, [row.statement_id]);
            row.bank_statements = found[0] || null;
          } else if (rel === 'financial_records' && row.matched_financial_record_id) {
            const found = runSql(`SELECT * FROM public.financial_records WHERE id = $1`, [row.matched_financial_record_id]);
            row.financial_records = found[0] || null;
          } else if (rel === 'invoice_items') {
            row.invoice_items = runSql(`SELECT * FROM public.invoice_items WHERE invoice_id = $1 ORDER BY line_order ASC`, [row.id]);
          } else if (rel === 'ai_messages') {
            row.ai_messages = runSql(`SELECT * FROM public.ai_messages WHERE conversation_id = $1 ORDER BY created_at ASC`, [row.id]);
          }
        }
      }
      return rows;
    }

    private execute() {
      try {
        const whereSql = this.filters.length > 0 ? `WHERE ${this.filters.join(' AND ')}` : '';
        let rows: Record<string, any>[] = [];

        if (this.op === 'select') {
          let limitSql = '';
          if (this.rangeVal) {
            limitSql = `LIMIT ${this.rangeVal[1] - this.rangeVal[0] + 1} OFFSET ${this.rangeVal[0]}`;
          } else if (this.limitVal !== null) {
            limitSql = `LIMIT ${this.limitVal}`;
          }
          rows = runSql(`SELECT * FROM public.${this.table} ${whereSql} ${this.orderClause} ${limitSql}`);
          if (this.selectOpts.count === 'exact' && this.selectOpts.head) {
            return { data: null, count: rows.length, error: null };
          }
          rows = this.attachRelations(rows);
          if (this.singleMode === 'single') {
            if (rows.length !== 1) return { data: null, error: { message: 'Expected single row' } };
            return { data: rows[0], error: null };
          }
          if (this.singleMode === 'maybeSingle') {
            return { data: rows[0] || null, error: null };
          }
          return { data: rows, count: rows.length, error: null };
        }

        if ((this.op === 'update' || this.op === 'delete') && this.table === 'audit_logs') {
          return {
            data: null,
            error: { message: 'audit_logs table is strictly append-only and immutable', code: '42501' },
          };
        }

        if (this.op === 'insert' || this.op === 'upsert') {
          const list = Array.isArray(this.payload) ? this.payload : [this.payload!];
          const insertedAll: Record<string, any>[] = [];
          for (const item of list) {
            const keys = Object.keys(item);
            const vals = keys.map((k) => item[k]);
            const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
            const conflictClause = this.op === 'upsert' ? 'ON CONFLICT (id) DO NOTHING' : '';
            const res = runSql(
              `INSERT INTO public.${this.table} (${keys.join(', ')}) VALUES (${placeholders}) ${conflictClause} RETURNING *`,
              vals,
              keys
            );
            insertedAll.push(...res);
          }
          if (this.singleMode === 'single') {
            return { data: insertedAll[0], error: null };
          }
          return { data: insertedAll, error: null };
        }

        if (this.op === 'update') {
          const obj = (this.payload || {}) as Record<string, unknown>;
          const keys = Object.keys(obj);
          const vals = keys.map((k) => obj[k]);
          const setSql = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
          rows = runSql(`UPDATE public.${this.table} SET ${setSql} ${whereSql} RETURNING *`, vals, keys);
          if (this.singleMode === 'single') {
            if (rows.length === 0) return { data: null, error: { message: 'Row not found' } };
            return { data: rows[0], error: null };
          }
          if (this.singleMode === 'maybeSingle') {
            return { data: rows[0] || null, error: null };
          }
          return { data: rows, error: null };
        }

        if (this.op === 'delete') {
          rows = runSql(`DELETE FROM public.${this.table} ${whereSql} RETURNING *`);
          return { data: rows, error: null };
        }

        return { data: null, error: null };
      } catch (err: any) {
        const msg = String(err?.message || err);
        let code = '50000';
        if (msg.includes('unique') || msg.includes('duplicate')) code = '23505';
        if (msg.includes('foreign key')) code = '23503';
        if (msg.includes('check constraint')) code = '23514';
        return { data: null, count: 0, error: { message: msg, code } };
      }
    }

    then<TResult1 = unknown, TResult2 = never>(
      onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
    ) {
      return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
    }
  }

  const storageBuckets = new Map<string, { id: string; name: string; public: boolean; file_size_limit?: number }>([
    ['company-documents', { id: 'company-documents', name: 'company-documents', public: false }],
    ['generated-documents', { id: 'generated-documents', name: 'generated-documents', public: false }],
    ['authorized-stamps', { id: 'authorized-stamps', name: 'authorized-stamps', public: false }],
    ['database-backups', { id: 'database-backups', name: 'database-backups', public: false }],
  ]);
  const storageObjects = new Map<string, { bucket: string; path: string; buffer: Buffer; contentType: string; createdAt: string }>();

  const RESTORE_DELETE_ORDER = [
    'notifications',
    'ai_actions',
    'ai_messages',
    'ai_conversations',
    'approvals',
    'deregistration_declarations',
    'deregistrations',
    'fta_reconsideration_letters',
    'compliance_tasks',
    'compliance_records',
    'corporate_tax_filing_reviews',
    'corporate_tax_registrations',
    'vat_filing_reviews',
    'vat_registrations',
    'vat_declarations',
    'invoice_items',
    'invoices',
    'reconciliation_matches',
    'reconciliations',
    'bank_transactions',
    'bank_statements',
    'suppliers',
    'customers',
    'financial_records',
    'generated_documents',
    'company_signatures',
    'company_stamps',
    'company_documents',
    'companies',
  ];
  const RESTORE_INSERT_ORDER = [...RESTORE_DELETE_ORDER].reverse();

  const fakeClient = {
    from: (table: string) => new QueryBuilder(table),
    rpc: async (fnName: string, args: Record<string, unknown> = {}) => {
      if (fnName !== 'restore_database_snapshot') {
        return { data: null, error: { message: `Unknown RPC: ${fnName}` } };
      }
      const snapshot = (args.p_snapshot || {}) as Record<string, unknown[]>;
      // Take an atomic memory backup before modifying tables so any failure rolls back cleanly
      const preState = new Map<string, Record<string, any>[]>();
      for (const tbl of RESTORE_DELETE_ORDER) {
        preState.set(tbl, pgDb.public.many(`SELECT * FROM public.${tbl}`));
      }
      const restoreColTypes: Record<string, string[]> = {};
      void restoreColTypes;

      try {
        if (Array.isArray(snapshot.admins)) {
          for (const adminRow of snapshot.admins as Record<string, unknown>[]) {
            const exists = pgDb.public.many(`SELECT id FROM public.admins WHERE id = ${formatParam(adminRow.id)}`);
            if (exists.length === 0) {
              const keys = Object.keys(adminRow);
              const vals = keys.map((k) => adminRow[k]);
              const ph = keys.map((_, i) => `$${i + 1}`).join(', ');
              runSql(`INSERT INTO public.admins (${keys.join(', ')}) VALUES (${ph})`, vals, keys);
            }
          }
        }

        for (const tbl of RESTORE_DELETE_ORDER) {
          pgDb.public.none(`DELETE FROM public.${tbl}`);
        }

        const restoredCounts: Record<string, number> = {};
        for (const tbl of RESTORE_INSERT_ORDER) {
          const tblRows = Array.isArray(snapshot[tbl]) ? (snapshot[tbl] as Record<string, unknown>[]) : [];
          for (const row of tblRows) {
            const keys = Object.keys(row);
            const vals = keys.map((k) => row[k]);
            const ph = keys.map((_, i) => `$${i + 1}`).join(', ');
            runSql(`INSERT INTO public.${tbl} (${keys.join(', ')}) VALUES (${ph})`, vals, keys);
          }
          restoredCounts[tbl] = tblRows.length;
        }

        if (Array.isArray(snapshot.audit_logs)) {
          for (const logRow of snapshot.audit_logs as Record<string, unknown>[]) {
            const exists = pgDb.public.many(`SELECT id FROM public.audit_logs WHERE id = ${formatParam(logRow.id)}`);
            if (exists.length === 0) {
              const keys = Object.keys(logRow);
              const vals = keys.map((k) => logRow[k]);
              const ph = keys.map((_, i) => `$${i + 1}`).join(', ');
              runSql(`INSERT INTO public.audit_logs (${keys.join(', ')}) VALUES (${ph})`, vals, keys);
            }
          }
        }

        return { data: { restoredCounts }, error: null };
      } catch (err: any) {
        // Atomic rollback to preState on any error
        for (const tbl of RESTORE_DELETE_ORDER) {
          pgDb.public.none(`DELETE FROM public.${tbl}`);
        }
        for (const tbl of RESTORE_INSERT_ORDER) {
          for (const row of preState.get(tbl) || []) {
            const keys = Object.keys(row);
            const vals = keys.map((k) => row[k]);
            const ph = keys.map((_, i) => `$${i + 1}`).join(', ');
            runSql(`INSERT INTO public.${tbl} (${keys.join(', ')}) VALUES (${ph})`, vals, keys);
          }
        }
        return { data: null, error: { message: err?.message || 'Snapshot restore failed and was rolled back' } };
      }
    },
    storage: {
      listBuckets: async () => ({ data: Array.from(storageBuckets.values()), error: null }),
      getBucket: async (id: string) => {
        const b = storageBuckets.get(id);
        return b ? { data: b, error: null } : { data: null, error: { message: 'Bucket not found' } };
      },
      createBucket: async (id: string, opts?: { public?: boolean; fileSizeLimit?: number }) => {
        const created = { id, name: id, public: Boolean(opts?.public), file_size_limit: opts?.fileSizeLimit };
        storageBuckets.set(id, created);
        return { data: created, error: null };
      },
      updateBucket: async (id: string, opts?: { public?: boolean }) => {
        const existing = storageBuckets.get(id);
        if (!existing) return { data: null, error: { message: 'Bucket not found' } };
        const updated = { ...existing, public: Boolean(opts?.public) };
        storageBuckets.set(id, updated);
        return { data: updated, error: null };
      },
      from: (bucket: string) => ({
        upload: async (objectPath: string, data: Buffer | Uint8Array | string, opts?: { contentType?: string; upsert?: boolean }) => {
          if (!storageBuckets.has(bucket)) return { data: null, error: { message: `Bucket "${bucket}" not found` } };
          const key = `${bucket}:${objectPath}`;
          if (!opts?.upsert && storageObjects.has(key)) {
            return { data: null, error: { message: 'The resource already exists' } };
          }
          const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
          storageObjects.set(key, {
            bucket,
            path: objectPath,
            buffer: buf,
            contentType: opts?.contentType || 'application/octet-stream',
            createdAt: new Date().toISOString(),
          });
          return { data: { path: objectPath }, error: null };
        },
        download: async (objectPath: string) => {
          const entry = storageObjects.get(`${bucket}:${objectPath}`);
          if (!entry) return { data: null, error: { message: 'Object not found' } };
          return {
            data: {
              arrayBuffer: async () => entry.buffer.buffer.slice(entry.buffer.byteOffset, entry.buffer.byteOffset + entry.buffer.byteLength),
            },
            error: null,
          };
        },
        list: async (prefix = '') => {
          if (!storageBuckets.has(bucket)) return { data: null, error: { message: `Bucket "${bucket}" not found` } };
          const normalizedPrefix = prefix ? (prefix.endsWith('/') ? prefix : `${prefix}/`) : '';
          const entries = Array.from(storageObjects.values())
            .filter((o) => o.bucket === bucket && (!normalizedPrefix || o.path.startsWith(normalizedPrefix)))
            .map((o) => ({
              name: normalizedPrefix ? o.path.slice(normalizedPrefix.length) : o.path,
              id: o.path,
              created_at: o.createdAt,
              metadata: { size: o.buffer.length, mimetype: o.contentType },
            }));
          return { data: entries, error: null };
        },
        createSignedUrl: async (objectPath: string, expiresIn: number) => {
          if (!storageObjects.has(`${bucket}:${objectPath}`)) {
            return { data: null, error: { message: 'Object not found' } };
          }
          return {
            data: { signedUrl: `https://signed.local.test/storage/v1/object/sign/${bucket}/${objectPath}?expiresIn=${expiresIn}` },
            error: null,
          };
        },
      }),
    },
  } as unknown as SupabaseClient;

  return { client: fakeClient, pgDb };
}
