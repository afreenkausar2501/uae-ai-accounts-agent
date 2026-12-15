import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setSupabaseClientForTest } from '../config/supabase';
import { ensureDefaultAdminExists } from '../controllers/authController';
import { createApp } from '../app';
import { env } from '../config/env';
import { ensureStorageDirectories } from '../middleware/upload';
import { createPgMemSupabaseClient } from './helpers/pgMemSupabaseAdapter';
import { migrateMongoBackupToSupabase, objectIdToUuid } from '../scripts/migrateMongoToSupabase';

const app = createApp();
let token = '';
let companyId = '';
let invoicePdfId = '';

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  ensureStorageDirectories();
  const { client } = createPgMemSupabaseClient();
  setSupabaseClientForTest(client);
  await ensureDefaultAdminExists();
});

afterAll(() => {
  setSupabaseClientForTest(null);
});

describe('UAE AI Accounts Agent — Supabase PostgreSQL Integration', () => {
  it('returns Supabase health status and blocks unauthenticated protected routes', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.database).toBe('supabase-postgresql');

    const unauth = await request(app).get('/api/dashboard/summary');
    expect(unauth.status).toBe(401);
  });

  it('logs in admin from PostgreSQL admins table and receives JWT token', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: env.adminEmail,
      password: env.adminPassword,
    });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    token = res.body.token;
  });

  it('enforces PostgreSQL foreign key constraints and runs Modules 1-4', async () => {
    // Foreign-key violation test: invalid company UUID
    const badFin = await request(app)
      .post('/api/modules/data-entry/financial-records')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyId: '00000000-0000-4000-a000-000000000999',
        type: 'income',
        category: 'Test',
        description: 'Should fail FK',
        transactionDate: '2026-01-15',
        amountAED: 100,
      });
    expect(badFin.status).toBe(404);

    // Module 1: Create Company & Financial Record
    const compRes = await request(app)
      .post('/api/modules/data-entry/companies')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Al Noor Gulf Advisory LLC',
        trn: '100456789012345',
        tradeLicenseNumber: 'CN-998877',
        tradeLicenseExpiry: '2027-06-30',
        emirate: 'Dubai',
        address: 'Downtown Dubai, Boulevard Plaza',
        email: 'finance@alnoor.ae',
        phone: '+971501234567',
        vatRegistered: true,
      });
    expect(compRes.status).toBe(201);
    companyId = compRes.body.company._id;
    expect(companyId).toMatch(/^[0-9a-f-]{36}$/i);

    const finRes = await request(app)
      .post('/api/modules/data-entry/financial-records')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyId,
        type: 'income',
        category: 'Advisory Fees',
        description: 'VAT Advisory Retainer',
        transactionDate: '2026-01-15',
        amountAED: 100000,
        vatRate: 5,
      });
    expect(finRes.status).toBe(201);
    expect(finRes.body.record.vatAmountAED).toBe(5000);

    // Module 2: Data Verification
    const verRes = await request(app)
      .post(`/api/modules/data-verification/verify/${companyId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(verRes.status).toBe(200);
    expect(verRes.body.reportDocumentId).toBeTruthy();

    // Module 3: Bank Reconciliation CSV upload & reconcile
    const csvContent = 'date,description,debit,credit,reference\n2026-01-15,VAT Advisory Retainer,0,105000,REF-01\n';
    const stmtRes = await request(app)
      .post('/api/modules/bank-reconciliation/statements/upload')
      .set('Authorization', `Bearer ${token}`)
      .field('companyId', companyId)
      .field('bankName', 'Emirates NBD')
      .field('accountNumber', 'AE123456789')
      .field('closingBalanceAED', '105000')
      .attach('file', Buffer.from(csvContent), 'statement.csv');
    expect(stmtRes.status).toBe(201);
    expect(stmtRes.body.transactionCount).toBe(1);

    const recRes = await request(app)
      .post(`/api/modules/bank-reconciliation/reconcile/${stmtRes.body.statement._id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.reconciliation.matchedCount).toBe(1);

    // Module 4: Create Invoice + normalized invoice_items, block unapproved issue, approve via queue, then issue
    const invRes = await request(app)
      .post('/api/modules/invoice-creation')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyId,
        issueDate: '2026-02-01',
        dueDate: '2026-03-01',
        customerName: 'Emirates Horizon Trading',
        customerTrn: '100999888777666',
        customerAddress: 'Business Bay, Dubai',
        items: [{ description: 'Tax Audit', quantity: 1, unitPriceAED: 10000, discountAED: 0, vatRate: 5 }],
      });
    expect(invRes.status).toBe(201);
    expect(invRes.body.invoice.grandTotalAED).toBe(10500);
    expect(invRes.body.invoice.items.length).toBe(1);
    const invId = invRes.body.invoice._id;

    const blockedIssue = await request(app)
      .post(`/api/modules/invoice-creation/${invId}/issue`)
      .set('Authorization', `Bearer ${token}`);
    expect(blockedIssue.status).toBe(400);

    const reqApp = await request(app)
      .post(`/api/modules/invoice-creation/${invId}/request-approval`)
      .set('Authorization', `Bearer ${token}`);
    expect(reqApp.status).toBe(200);

    const decideRes = await request(app)
      .post(`/api/approvals/${reqApp.body.approval._id}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'approved', reviewerNotes: 'Verified figures' });
    expect(decideRes.status).toBe(200);

    const issueRes = await request(app)
      .post(`/api/modules/invoice-creation/${invId}/issue`)
      .set('Authorization', `Bearer ${token}`);
    expect(issueRes.status).toBe(200);
    expect(issueRes.body.invoice.status).toBe('issued');
    invoicePdfId = issueRes.body.pdfDocumentId;
  });

  it('runs Modules 5-15, AI Agent, Dashboard, Backup, and MongoDB-to-UUID Backup Migration', async () => {
    // Module 5: VAT Declaration
    const vatDecl = await request(app)
      .post('/api/modules/vat-declaration')
      .set('Authorization', `Bearer ${token}`)
      .send({ companyId, taxPeriod: '2026-Q1', trailing12MonthsTaxableTurnoverAED: 420000 });
    expect(vatDecl.status).toBe(201);
    expect(vatDecl.body.declaration.eligibilityResult).toBe('MANDATORY');

    // Module 6: VAT Registration
    const vatReg = await request(app)
      .post('/api/modules/vat-registration')
      .set('Authorization', `Bearer ${token}`)
      .send({ companyId, businessActivities: 'Consultancy', authorizedSignatory: 'Tariq Al Mansoori' });
    expect(vatReg.status).toBe(201);

    // Module 7: VAT Filing
    const vatFiling = await request(app)
      .post('/api/modules/vat-filing')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyId,
        taxPeriod: '2026-Q1',
        periodStart: '2026-01-01',
        periodEnd: '2026-03-31',
        standardRatedSalesAED: 100000,
        declaredOutputVatAED: 5000,
        standardRatedPurchasesAED: 0,
        declaredInputVatAED: 0,
      });
    expect(vatFiling.status).toBe(201);

    // Module 8: CT Filing
    const ctFiling = await request(app)
      .post('/api/modules/ct-filing')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyId,
        taxPeriod: 'FY-2025',
        periodStart: '2025-01-01',
        periodEnd: '2025-12-31',
        totalIncomeAED: 5000000,
        totalExpensesAED: 4200000,
      });
    expect(ctFiling.status).toBe(201);
    expect(ctFiling.body.review.corporateTaxPayableAED).toBe(38250);

    // Module 9: Expiry Report
    const expRep = await request(app)
      .post(`/api/modules/expiry-documents/report/${companyId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(expRep.status).toBe(200);

    // Module 10: CT Registration
    const ctReg = await request(app)
      .post('/api/modules/ct-registration')
      .set('Authorization', `Bearer ${token}`)
      .send({ companyId, businessActivity: 'Consultancy', authorizedSignatory: 'Tariq Al Mansoori', annualRevenueAED: 5000000 });
    expect(ctReg.status).toBe(201);

    // Module 11: Compliance
    const compRec = await request(app)
      .post('/api/modules/compliance/records')
      .set('Authorization', `Bearer ${token}`)
      .send({ companyId });
    expect(compRec.status).toBe(201);

    // Module 12: FTA Reconsideration
    const fta = await request(app)
      .post('/api/modules/fta-reconsideration')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyId,
        ftaDecisionReference: 'FTA-PEN-2026-88',
        ftaDecisionDate: '2026-02-10',
        penaltyAmountAED: 10000,
        reasonForReconsideration: 'First-time filing system delay with proof of payment',
      });
    expect(fta.status).toBe(201);

    // Module 13 & 14: Deregistration & Declaration
    const dereg = await request(app)
      .post('/api/modules/deregistration')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyId,
        taxType: 'VAT',
        reason: 'Cessation',
        cessationOrThresholdDate: '2026-04-01',
        trailing12MonthsTurnoverAED: 50000,
      });
    expect(dereg.status).toBe(201);

    const deregDecl = await request(app)
      .post('/api/modules/deregistration-declaration')
      .set('Authorization', `Bearer ${token}`)
      .send({ companyId, taxType: 'VAT', reason: 'Cessation', effectiveDate: '2026-04-01' });
    expect(deregDecl.status).toBe(201);

    // Module 15: Stamp & Sign safeguard check
    const unapprovedStamp = await request(app)
      .post('/api/modules/stamp-sign/apply')
      .set('Authorization', `Bearer ${token}`)
      .send({ generatedDocumentId: invoicePdfId, explicitAdminApproval: false });
    expect(unapprovedStamp.status).toBe(400);

    // Central AI Agent
    const aiRes = await request(app)
      .post('/api/ai/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ instruction: 'Check this company VAT filing', companyId });
    expect(aiRes.status).toBe(200);
    expect(aiRes.body.detectedModule.module).toBe('vat-filing');

    // Dashboard & Backup
    const dash = await request(app).get('/api/dashboard/summary').set('Authorization', `Bearer ${token}`);
    expect(dash.status).toBe(200);
    expect(dash.body.kpis.totalCompanies).toBe(1);
    expect(dash.body.moduleStatus.length).toBe(15);

    const backup = await request(app).post('/api/system/backups').set('Authorization', `Bearer ${token}`);
    expect(backup.status).toBe(201);

    // Deterministic ObjectId -> UUID & MongoDB backup migration check
    const u1 = objectIdToUuid('6b1f8aa3731d5ffea029d19f');
    const u2 = objectIdToUuid('6b1f8aa3731d5ffea029d19f');
    expect(u1).toBe(u2);
    expect(u1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);

    const backupsDir = path.resolve(__dirname, '../../storage/backups');
    const legacyBackup = fs.existsSync(backupsDir)
      ? fs.readdirSync(backupsDir).find((f) => f.startsWith('uae-accounts-backup-'))
      : undefined;
    if (legacyBackup) {
      const migrationRep = await migrateMongoBackupToSupabase(path.join(backupsDir, legacyBackup));
      expect(migrationRep.warnings).toEqual([]);
      expect(migrationRep.tables.companies.insertedCount).toBeGreaterThanOrEqual(1);
    }
  });
});
