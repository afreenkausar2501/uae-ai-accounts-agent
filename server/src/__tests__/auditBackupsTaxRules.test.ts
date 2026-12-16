import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setSupabaseClientForTest } from '../config/supabase';
import { ensureDefaultAdminExists } from '../controllers/authController';
import { createApp } from '../app';
import { env } from '../config/env';
import { serializeTaxRulePayload, UAE_TAX_RULES_REGISTRY } from '../config/uaeTaxRules';
import { createPgMemSupabaseClient } from './helpers/pgMemSupabaseAdapter';

const app = createApp();
let token = '';
let testClient: ReturnType<typeof createPgMemSupabaseClient>['client'];

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  const { client } = createPgMemSupabaseClient();
  testClient = client;
  setSupabaseClientForTest(client);
  await ensureDefaultAdminExists();

  const loginRes = await request(app).post('/api/auth/login').send({
    email: env.adminEmail,
    password: env.adminPassword,
  });
  token = loginRes.body.token;
});

afterAll(() => {
  setSupabaseClientForTest(null);
});

describe('Audit Logs, Versioned UAE Tax Rules & Supabase Storage Backups', () => {
  it('1. Verifies Supabase PostgreSQL & private database-backups Storage bucket health and enforces admin auth', async () => {
    const unauth = await request(app).get('/api/system/backups');
    expect(unauth.status).toBe(401);

    const statusRes = await request(app)
      .get('/api/system/supabase-status')
      .set('Authorization', `Bearer ${token}`);

    expect(statusRes.status).toBe(200);
    expect(statusRes.body.supabase.database.connected).toBe(true);
    expect(statusRes.body.supabase.database.status).toBe('Connected');
    expect(statusRes.body.supabase.backupStorage.verified).toBe(true);
    expect(statusRes.body.supabase.backupStorage.bucket).toBe('database-backups');
    expect(statusRes.body.supabase.backupStorage.isPrivate).toBe(true);
    expect(statusRes.body.supabase.backupStorage.status).toBe('Connected');
  });

  it('2. Creates, uploads, verifies checksum, lists, downloads & previews safe restore from Supabase Storage', async () => {
    // Seed a company so backup contains real data
    const compRes = await request(app)
      .post('/api/modules/data-entry/companies')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Al Noor Horizons LLC',
        trn: '100888999000111',
        tradeLicenseNumber: 'DXB-990011',
        emirate: 'Dubai',
        address: 'Downtown Dubai',
        email: 'finance@alnoor.ae',
        phone: '+971501239876',
        vatRegistered: true,
      });
    expect(compRes.status).toBe(201);
    const companyId = compRes.body.company._id;

    // Create & upload backup to Supabase Storage
    const createRes = await request(app)
      .post('/api/system/backups')
      .set('Authorization', `Bearer ${token}`)
      .send({ notes: 'Baseline verified snapshot' });

    expect(createRes.status).toBe(201);
    const backup = createRes.body.backup;
    expect(backup.storageProvider).toBe('supabase-storage');
    expect(backup.storageBucket).toBe('database-backups');
    expect(backup.backupStatus).toBe('completed');
    expect(backup.checksumSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(backup.totalRows).toBeGreaterThanOrEqual(2);

    // List backups
    const listRes = await request(app).get('/api/system/backups').set('Authorization', `Bearer ${token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.backups.length).toBeGreaterThanOrEqual(1);
    expect(listRes.body.backups[0].storageObjectPresent).toBe(true);

    // Verify integrity & checksum
    const verifyRes = await request(app)
      .post(`/api/system/backups/${backup.id}/verify`)
      .set('Authorization', `Bearer ${token}`);
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.integrity.fileExists).toBe(true);
    expect(verifyRes.body.integrity.checksumValid).toBe(true);
    expect(verifyRes.body.integrity.jsonValid).toBe(true);
    expect(verifyRes.body.integrity.versionValid).toBe(true);
    expect(verifyRes.body.integrity.schemaValid).toBe(true);

    // Download signed URL & streamed JSON
    const dlMeta = await request(app)
      .get(`/api/system/backups/${backup.id}/download`)
      .set('Authorization', `Bearer ${token}`);
    expect(dlMeta.status).toBe(200);
    expect(dlMeta.body.signedUrl).toContain('database-backups');

    const dlStream = await request(app)
      .get(`/api/system/backups/${backup.id}/download?stream=1`)
      .set('Authorization', `Bearer ${token}`);
    expect(dlStream.status).toBe(200);
    const parsedJson = JSON.parse(dlStream.text);
    expect(parsedJson.metadata.backupVersion).toBe('2.0');
    expect(Array.isArray(parsedJson.data.companies)).toBe(true);

    // Restore preview
    const previewRes = await request(app)
      .post(`/api/system/backups/${backup.id}/restore-preview`)
      .set('Authorization', `Bearer ${token}`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.preview.canRestore).toBe(true);

    // Reject restore without exact confirmation
    const unconfirmed = await request(app)
      .post(`/api/system/backups/${backup.id}/restore`)
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmPhrase: 'yes', confirmFileName: backup.fileName });
    expect(unconfirmed.status).toBe(400);

    // Delete company directly to verify restore brings it back AND creates pre-restore safety backup
    await testClient.from('companies').delete().eq('id', companyId);
    const afterDelete = await testClient.from('companies').select('id').eq('id', companyId);
    expect((afterDelete.data || []).length).toBe(0);

    const restoreRes = await request(app)
      .post(`/api/system/backups/${backup.id}/restore`)
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmPhrase: 'CONFIRM RESTORE', confirmFileName: backup.fileName });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.preRestoreBackup.fileName).toContain('uae-accounts-supabase-backup-');

    const afterRestore = await testClient.from('companies').select('*').eq('id', companyId);
    expect((afterRestore.data || []).length).toBe(1);
    expect(afterRestore.data![0].name).toBe('Al Noor Horizons LLC');
  });

  it('3. Rejects restore when backup checksum fails verification and preserves live data', async () => {
    const bkpRes = await request(app).post('/api/system/backups').set('Authorization', `Bearer ${token}`);
    const backup = bkpRes.body.backup;

    // Tamper storage object bytes cleanly to simulate corruption
    await testClient.storage
      .from('database-backups')
      .upload(backup.storagePath, Buffer.from('{"corrupted":true}'), { upsert: true, contentType: 'application/json' });

    const verifyCorrupted = await request(app)
      .post(`/api/system/backups/${backup.id}/verify`)
      .set('Authorization', `Bearer ${token}`);
    expect(verifyCorrupted.status).toBe(200);
    expect(verifyCorrupted.body.integrity.checksumValid).toBe(false);
    expect(verifyCorrupted.body.backup.backupStatus).toBe('verification_failed');

    const blockedRestore = await request(app)
      .post(`/api/system/backups/${backup.id}/restore`)
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmPhrase: 'CONFIRM RESTORE', confirmFileName: backup.fileName });
    expect(blockedRestore.status).toBe(400);
    expect(blockedRestore.body.error).toContain('checksum');
  });

  it('4. Manages versioned UAE Tax Rules (draft, review, approval, activation, locking historical versions, validation)', async () => {
    const initialRes = await request(app).get('/api/system/tax-rules').set('Authorization', `Bearer ${token}`);
    expect(initialRes.status).toBe(200);
    expect(initialRes.body.currentVersion).toBe('UAE-TAX-2025.1');
    const active2025 = initialRes.body.versionRecords.find((r: { version: string }) => r.version === 'UAE-TAX-2025.1');
    expect(active2025).toBeTruthy();

    // Prevent modifying active historical rule directly
    const lockEdit = await request(app)
      .put(`/api/system/tax-rules/${active2025.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ changeSummary: 'Attempt overwrite active version' });
    expect(lockEdit.status).toBe(409);

    // Create a new 2026 draft rule version
    const draftPayload = serializeTaxRulePayload(UAE_TAX_RULES_REGISTRY['UAE-TAX-2025.1']);
    const draftRes = await request(app)
      .post('/api/system/tax-rules')
      .set('Authorization', `Bearer ${token}`)
      .send({
        version: 'UAE-TAX-2026.1',
        effectiveFrom: '2026-01-01',
        effectiveUntil: null,
        officialSourceReference:
          'UAE Federal Decree-Law No. 8 of 2017 & Federal Decree-Law No. 47 of 2022 (2026 Confirmed Guidance)',
        changeSummary: 'FY 2026 verified schedule',
        rulesPayload: draftPayload,
      });
    expect(draftRes.status).toBe(201);
    const draftId = draftRes.body.ruleVersion.id;
    expect(draftRes.body.ruleVersion.approvalStatus).toBe('draft');
    expect(draftRes.body.ruleVersion.isActive).toBe(false);

    // Block activating unapproved draft
    const earlyActivate = await request(app)
      .post(`/api/system/tax-rules/${draftId}/activate`)
      .set('Authorization', `Bearer ${token}`);
    expect(earlyActivate.status).toBe(400);

    // Review -> Approve -> Activate workflow
    const rev = await request(app)
      .post(`/api/system/tax-rules/${draftId}/submit-review`)
      .set('Authorization', `Bearer ${token}`);
    expect(rev.status).toBe(200);
    expect(rev.body.ruleVersion.approvalStatus).toBe('in_review');

    const appv = await request(app)
      .post(`/api/system/tax-rules/${draftId}/approve`)
      .set('Authorization', `Bearer ${token}`);
    expect(appv.status).toBe(200);
    expect(appv.body.ruleVersion.approvalStatus).toBe('approved');

    const act = await request(app)
      .post(`/api/system/tax-rules/${draftId}/activate`)
      .set('Authorization', `Bearer ${token}`);
    expect(act.status).toBe(200);
    expect(act.body.ruleVersion.approvalStatus).toBe('active');
    expect(act.body.ruleVersion.isActive).toBe(true);

    // Verify historical 2025.1 was archived cleanly, not deleted
    const afterRes = await request(app).get('/api/system/tax-rules').set('Authorization', `Bearer ${token}`);
    expect(afterRes.body.currentVersion).toBe('UAE-TAX-2026.1');
    const old2025 = afterRes.body.versionRecords.find((r: { version: string }) => r.version === 'UAE-TAX-2025.1');
    expect(old2025.approvalStatus).toBe('archived');
    expect(old2025.isActive).toBe(false);

    // Validate calculation against specific rule period
    const calcRes = await request(app)
      .post('/api/system/tax-rules/validate-calculation')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ruleVersion: 'UAE-TAX-2025.1',
        taxPeriodEnd: '2025-12-31',
        trailing12MonthsTaxableTurnoverAED: 400000,
        accountingProfitAED: 500000,
        annualRevenueAED: 4000000,
      });
    expect(calcRes.status).toBe(200);
    expect(calcRes.body.validation.resolvedRuleVersion).toBe('UAE-TAX-2025.1');
    expect(calcRes.body.validation.vatCheck.eligibility).toBe('MANDATORY');
    expect(calcRes.body.validation.ctCheck.corporateTaxPayableAED).toBe(11250);
  });

  it('5. Enforces immutable audit_logs (blocks edits/deletes at API & DB level and records tamper attempts)', async () => {
    const logsRes = await request(app).get('/api/system/audit-logs').set('Authorization', `Bearer ${token}`);
    expect(logsRes.status).toBe(200);
    expect(logsRes.body.logs.length).toBeGreaterThanOrEqual(5);

    const actions = logsRes.body.logs.map((l: { action: string }) => l.action);
    expect(actions).toContain('CREATE_DATABASE_BACKUP');
    expect(actions).toContain('DOWNLOAD_DATABASE_BACKUP');
    expect(actions).toContain('RESTORE_DATABASE_BACKUP');
    expect(actions).toContain('CREATE_TAX_RULE_VERSION');
    expect(actions).toContain('APPROVE_TAX_RULE_VERSION');
    expect(actions).toContain('ACTIVATE_TAX_RULE_VERSION');

    const sampleLog = logsRes.body.logs[0];
    expect(sampleLog.requestId).toBeTruthy();

    // API blocks DELETE/PUT on audit_logs
    const delAttempt = await request(app)
      .delete(`/api/system/audit-logs/${sampleLog.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(delAttempt.status).toBe(403);

    const patchAttempt = await request(app)
      .put(`/api/system/audit-logs/${sampleLog.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'TAMPERED' });
    expect(patchAttempt.status).toBe(403);

    // DB adapter itself also refuses UPDATE / DELETE on audit_logs
    const dbDel = await testClient.from('audit_logs').delete().eq('id', sampleLog.id);
    expect(dbDel.error).toBeTruthy();
    expect(dbDel.error?.message).toContain('immutable');

    const afterLogs = await request(app).get('/api/system/audit-logs').set('Authorization', `Bearer ${token}`);
    expect(afterLogs.body.logs.some((l: { action: string }) => l.action === 'ATTEMPTED_AUDIT_LOG_MUTATION')).toBe(true);
  });

  it('6. Validates JSON schema & business rules, compares versions, restores draft safely, and isolates drafts from live modules', async () => {
    // Validate double-escaped trnPattern detection & impossible threshold rejection
    const badPayload = serializeTaxRulePayload(UAE_TAX_RULES_REGISTRY['UAE-TAX-2025.1']);
    badPayload.vat.trnPattern = '^100\\\\d{12}$';
    badPayload.vat.voluntaryRegistrationThresholdAED = 500000;

    const valRes = await request(app)
      .post('/api/system/tax-rules/validate-payload')
      .set('Authorization', `Bearer ${token}`)
      .send({ rulesPayload: badPayload });
    expect(valRes.status).toBe(200);
    expect(valRes.body.validation.businessValid).toBe(false);
    expect(valRes.body.validation.businessErrors.some((e: string) => e.includes('voluntaryRegistrationThresholdAED'))).toBe(true);
    expect(valRes.body.validation.businessErrors.some((e: string) => e.includes('trnPattern'))).toBe(true);

    // Create an unapproved draft with altered 12% VAT rate -> must NEVER affect live invoice/VAT modules
    const unapprovedDraftPayload = serializeTaxRulePayload(UAE_TAX_RULES_REGISTRY['UAE-TAX-2025.1']);
    unapprovedDraftPayload.vat.standardRate = 0.12;
    const unapprovedDraft = await request(app)
      .post('/api/system/tax-rules')
      .set('Authorization', `Bearer ${token}`)
      .send({
        version: 'UAE-TAX-2099.DRAFT',
        effectiveFrom: '2026-01-01',
        officialSourceReference: 'Draft Legislative Proposal Under Review — Do Not Activate',
        changeSummary: 'Hypothetical 12% VAT draft test',
        rulesPayload: unapprovedDraftPayload,
      });
    expect(unapprovedDraft.status).toBe(201);

    // Live calculation & module-bindings must continue using approved UAE-TAX-2026.1 (5% VAT), NOT the draft!
    const bindingsRes = await request(app)
      .get('/api/system/tax-rules/module-bindings')
      .set('Authorization', `Bearer ${token}`);
    expect(bindingsRes.status).toBe(200);
    expect(bindingsRes.body.activeVersion).toBe('UAE-TAX-2026.1');
    expect(bindingsRes.body.bindings.length).toBe(15);

    const calcLive = await request(app)
      .post('/api/system/tax-rules/validate-calculation')
      .set('Authorization', `Bearer ${token}`)
      .send({
        taxPeriodEnd: '2026-06-30',
        trailing12MonthsTaxableTurnoverAED: 400000,
      });
    expect(calcLive.status).toBe(200);
    expect(calcLive.body.validation.vatCheck.standardVatRate).toBe(0.05);

    // Restore archived UAE-TAX-2025.1 as a new draft without altering archived 2025.1
    const allRules = await request(app).get('/api/system/tax-rules').set('Authorization', `Bearer ${token}`);
    const arch2025 = allRules.body.versionRecords.find((r: { version: string }) => r.version === 'UAE-TAX-2025.1');
    const restoreDraftRes = await request(app)
      .post(`/api/system/tax-rules/${arch2025.id}/restore-draft`)
      .set('Authorization', `Bearer ${token}`)
      .send({ newVersion: 'UAE-TAX-2025.RESTORED' });
    expect(restoreDraftRes.status).toBe(201);
    expect(restoreDraftRes.body.ruleVersion.approvalStatus).toBe('draft');
    expect(restoreDraftRes.body.ruleVersion.parentVersion).toBe('UAE-TAX-2025.1');

    // Compare two versions via API
    const compRes = await request(app)
      .get(`/api/system/tax-rules/compare?versionA=${arch2025.id}&versionB=${unapprovedDraft.body.ruleVersion.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(compRes.status).toBe(200);
    expect(compRes.body.comparison.diffs.some((d: { path: string }) => d.path === 'vat.standardRate')).toBe(true);
  });
});
