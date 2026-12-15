import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setSupabaseClientForTest } from '../config/supabase';
import { ensureDefaultAdminExists } from '../controllers/authController';
import { createApp } from '../app';
import { env } from '../config/env';
import { ensureStorageDirectories } from '../middleware/upload';
import { createPgMemSupabaseClient } from './helpers/pgMemSupabaseAdapter';

const app = createApp();
let token = '';
let existingCompanyId = '';

async function createSamplePdfBuffer(lines: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    for (const line of lines) {
      doc.text(line);
    }
    doc.end();
  });
}

function createSampleExcelBuffer(rows: Record<string, unknown>[]): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

// Minimal 1x1 valid PNG buffer for OCR/image upload pipeline test
const SAMPLE_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

async function createSampleDocxBuffer(lines: string[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  const paragraphs = lines
    .map((line) => `<w:p><w:r><w:t>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</w:t></w:r></w:p>`)
    .join('');
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  ensureStorageDirectories();
  const { client } = createPgMemSupabaseClient();
  setSupabaseClientForTest(client);
  await ensureDefaultAdminExists();

  const loginRes = await request(app).post('/api/auth/login').send({
    email: env.adminEmail,
    password: env.adminPassword,
  });
  token = loginRes.body.token;

  const compRes = await request(app)
    .post('/api/modules/data-entry/companies')
    .set('Authorization', `Bearer ${token}`)
    .send({
      name: 'Emirates Crescent Consulting LLC',
      trn: '100777888999111',
      tradeLicenseNumber: 'DXB-881122',
      tradeLicenseExpiry: '2025-01-01', // expired for expiry detection test
      emirate: 'Dubai',
      address: 'DIFC Gate Village',
      email: 'accounts@emiratescrescent.ae',
      phone: '+971509998877',
      vatRegistered: true,
    });
  existingCompanyId = compRes.body.company._id;

  await request(app)
    .post('/api/modules/data-entry/financial-records')
    .set('Authorization', `Bearer ${token}`)
    .send({
      companyId: existingCompanyId,
      type: 'income',
      category: 'Tax Advisory',
      description: 'Annual Retainer',
      transactionDate: '2026-01-20',
      amountAED: 500000,
      vatRate: 5,
    });
});

afterAll(() => {
  setSupabaseClientForTest(null);
});

describe('End-to-End AI Agent & File Upload Automation', () => {
  it('1. Uploads a PDF (new company trade license) and auto-creates company + verification + expiry + compliance', async () => {
    const pdfBuf = await createSamplePdfBuffer([
      'DUBAI COMMERCIAL TRADE LICENSE',
      'Company Name: Falcon Crest Trading LLC',
      'Trade License No: CN-5544332',
      'TRN: 100333444555666',
      'Address: Business Bay, Dubai, UAE',
      'Email: info@falconcrest.ae',
      'Expiry Date: 2027-08-15',
    ]);

    const res = await request(app)
      .post('/api/ai/command-with-file')
      .set('Authorization', `Bearer ${token}`)
      .field('instruction', "Process this company's documents.")
      .attach('files', pdfBuf, 'falcon_trade_license.pdf');

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.company).toBeTruthy();
    expect(res.body.company.name).toContain('Falcon Crest Trading LLC');
    expect(res.body.extractedDocuments[0].documentType).toBe('trade_license');
    expect(res.body.generatedDocuments.length).toBeGreaterThanOrEqual(2);
    expect(res.body.timeline.length).toBeGreaterThanOrEqual(3);
  });

  it('2. Uploads Excel (.xlsx) bank statement with files-only (no text) and runs bank reconciliation', async () => {
    const xlsxBuf = createSampleExcelBuffer([
      { date: '2026-01-20', description: 'Annual Retainer', debit: 0, credit: 525000, reference: 'REF-500' },
      { date: '2026-01-22', description: 'Office Rent', debit: 15000, credit: 0, reference: 'REF-RENT' },
    ]);

    const res = await request(app)
      .post('/api/ai/command-with-file')
      .set('Authorization', `Bearer ${token}`)
      .field('companyId', existingCompanyId)
      .attach('files', xlsxBuf, 'bank_statement_jan.xlsx');

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.executedModules).toContain('bank-reconciliation');
    expect(res.body.approvalsCreated.length).toBeGreaterThanOrEqual(1);
    expect(res.body.generatedDocuments.some((d: { category: string }) => d.category === 'reconciliation_report')).toBe(true);
  });

  it('3. Uploads CSV + PNG image together (multi-file upload) and runs OCR + CSV extraction', async () => {
    const csvBuf = Buffer.from('date,description,type,amountAED,vatRate\n2026-02-01,IT Services,expense,10000,5\n');

    const res = await request(app)
      .post('/api/ai/command-with-file')
      .set('Authorization', `Bearer ${token}`)
      .field('companyId', existingCompanyId)
      .field('instruction', 'Enter all company information from the uploaded documents.')
      .attach('files', csvBuf, 'expenses.csv')
      .attach('files', SAMPLE_PNG_BUFFER, 'vat_certificate.png');

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.extractedDocuments.length).toBe(2);
    expect(res.body.extractedMeta.length).toBe(2);
    expect(res.body.extractedDocuments.some((d: { extractionMethod: string }) => d.extractionMethod === 'ocr')).toBe(true);
  });

  it('4. Executes text-only commands: Invoice, VAT Filing, CT Filing, Expiry Detection, FTA Reconsideration & saves history in Supabase', async () => {
    const invRes = await request(app)
      .post('/api/ai/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ instruction: 'Create a VAT invoice.', companyId: existingCompanyId });
    expect(invRes.status).toBe(200);
    expect(invRes.body.executedModules).toContain('invoice-creation');
    expect(invRes.body.approvalsCreated.length).toBe(1);

    const vatRes = await request(app)
      .post('/api/ai/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ instruction: 'Check VAT filing.', companyId: existingCompanyId });
    expect(vatRes.status).toBe(200);
    expect(vatRes.body.executedModules).toContain('vat-filing');
    expect(vatRes.body.computedFigures.vatFiling).toBeTruthy();

    const ctRes = await request(app)
      .post('/api/ai/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ instruction: 'Check Corporate Tax filing.', companyId: existingCompanyId });
    expect(ctRes.status).toBe(200);
    expect(ctRes.body.executedModules).toContain('ct-filing');
    expect(ctRes.body.computedFigures.corporateTax).toBeTruthy();

    const expRes = await request(app)
      .post('/api/ai/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ instruction: 'Find expired documents.' });
    expect(expRes.status).toBe(200);
    expect(expRes.body.executedModules).toContain('expiry-documents');

    const ftaRes = await request(app)
      .post('/api/ai/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ instruction: 'Draft an FTA reconsideration letter for late filing penalty', companyId: existingCompanyId });
    expect(ftaRes.status).toBe(200);
    expect(ftaRes.body.executedModules).toContain('fta-reconsideration');

    // Verify processing history saved in Supabase ai_actions
    const actionsRes = await request(app).get('/api/ai/actions').set('Authorization', `Bearer ${token}`);
    expect(actionsRes.status).toBe(200);
    expect(actionsRes.body.actions.length).toBeGreaterThanOrEqual(5);
  });

  it('5. Uploads DOCX (FTA notice) and extracts text via mammoth + drafts FTA reconsideration letter', async () => {
    const docxBuf = await createSampleDocxBuffer([
      'FEDERAL TAX AUTHORITY PENALTY NOTICE',
      'Company Name: Emirates Crescent Consulting LLC',
      'Decision Ref: FTA-DEC-2026-991',
      'Penalty Amount: AED 10,000',
    ]);

    const res = await request(app)
      .post('/api/ai/command-with-file')
      .set('Authorization', `Bearer ${token}`)
      .field('companyId', existingCompanyId)
      .field('instruction', 'Draft an FTA reconsideration letter.')
      .attach('files', docxBuf, 'fta_penalty_notice.docx');

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.extractedDocuments[0].extractionMethod).toBe('docx');
    expect(res.body.executedModules).toContain('fta-reconsideration');
    expect(res.body.generatedDocuments.some((d: { category: string }) => d.category === 'fta_reconsideration_pdf')).toBe(true);
    expect(res.body.approvalsCreated.length).toBeGreaterThanOrEqual(1);
  });
});
