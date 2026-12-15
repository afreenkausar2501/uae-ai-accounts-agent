import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getSupabaseAdmin } from '../config/supabase';

/**
 * Deterministically converts a 24-char MongoDB ObjectId (or arbitrary ID string) into a valid UUID v4-formatted string
 * so all relational foreign keys remain 100% consistent across collections.
 */
export function objectIdToUuid(objectId: string | undefined | null): string | null {
  if (!objectId) return null;
  const raw = String(objectId).trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    return raw.toLowerCase();
  }
  const hash = crypto.createHash('sha256').update(`mongo-oid:${raw}`).digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(13, 16)}`,
    `a${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join('-');
}

export interface MigrationReport {
  sourceFile: string;
  migratedAt: string;
  tables: Record<string, { sourceCount: number; insertedCount: number }>;
  warnings: string[];
}

export async function migrateMongoBackupToSupabase(backupJsonPath: string): Promise<MigrationReport> {
  const absPath = path.resolve(backupJsonPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`MongoDB backup file not found: ${absPath}`);
  }

  const parsed = JSON.parse(fs.readFileSync(absPath, 'utf8')) as {
    data: Record<string, Array<Record<string, any>>>;
  };
  const data = parsed.data || {};
  const supabase = getSupabaseAdmin();
  const report: MigrationReport = {
    sourceFile: absPath,
    migratedAt: new Date().toISOString(),
    tables: {},
    warnings: [],
  };

  const upsertBatch = async (table: string, rows: Record<string, unknown>[], sourceCount: number) => {
    if (rows.length === 0) {
      report.tables[table] = { sourceCount, insertedCount: 0 };
      return;
    }
    const { data: out, error } = await supabase.from(table).upsert(rows, { onConflict: 'id' }).select('id');
    if (error) {
      report.warnings.push(`${table}: ${error.message}`);
      report.tables[table] = { sourceCount, insertedCount: 0 };
      return;
    }
    report.tables[table] = { sourceCount, insertedCount: (out || []).length };
  };

  // 1. admins (deduplicate by email if seedAdmin already created the admin)
  const { data: existingAdmins } = await supabase.from('admins').select('email');
  const existingEmails = new Set((existingAdmins || []).map((a) => String(a.email).toLowerCase()));
  const admins = (data.admins || [])
    .filter((a) => !existingEmails.has(String(a.email).toLowerCase()))
    .map((a) => ({
      id: objectIdToUuid(a._id),
      name: a.name,
      email: String(a.email).toLowerCase(),
      password_hash: a.passwordHash,
      role: a.role || 'admin',
      is_active: a.isActive ?? true,
      last_login_at: a.lastLoginAt || null,
      deleted_at: a.deletedAt || null,
      created_at: a.createdAt || new Date().toISOString(),
    }));
  await upsertBatch('admins', admins, (data.admins || []).length);

  // 2. companies
  const companies = (data.companies || []).map((c) => ({
    id: objectIdToUuid(c._id),
    company_code: c.companyCode,
    name: c.name,
    legal_name: c.legalName || null,
    trn: c.trn || null,
    corporate_tax_trn: c.corporateTaxTrn || null,
    trade_license_number: c.tradeLicenseNumber,
    trade_license_authority: c.tradeLicenseAuthority || null,
    trade_license_expiry: c.tradeLicenseExpiry ? String(c.tradeLicenseExpiry).slice(0, 10) : null,
    emirate: c.emirate || 'Dubai',
    address: c.address,
    po_box: c.poBox || null,
    email: String(c.email).toLowerCase(),
    phone: c.phone,
    website: c.website || null,
    business_activity: c.businessActivity || null,
    financial_year_end_month: c.financialYearEndMonth || 12,
    vat_registered: Boolean(c.vatRegistered),
    ct_registered: Boolean(c.ctRegistered),
    verification_status: c.verificationStatus || 'pending_review',
    verification_notes: c.verificationNotes || null,
    entry_history: c.entryHistory || [],
    deleted_at: c.deletedAt || null,
    created_at: c.createdAt || new Date().toISOString(),
  }));
  await upsertBatch('companies', companies, companies.length);

  // 3. company_documents
  const docs = (data.companydocuments || []).map((d) => ({
    id: objectIdToUuid(d._id),
    company_id: objectIdToUuid(d.companyId),
    document_type: d.documentType || 'other',
    title: d.title,
    document_number: d.documentNumber || null,
    issue_date: d.issueDate ? String(d.issueDate).slice(0, 10) : null,
    expiry_date: d.expiryDate ? String(d.expiryDate).slice(0, 10) : null,
    expiry_status: d.expiryStatus || 'no_expiry',
    file_name: d.fileName,
    file_path: d.filePath,
    mime_type: d.mimeType || 'application/octet-stream',
    file_size: d.fileSize || 0,
    extracted_text: d.extractedText || null,
    extracted_fields: d.extractedFields || null,
    ocr_confidence: d.ocrConfidence ?? null,
    status: d.status || 'active',
    deleted_at: d.deletedAt || null,
  }));
  await upsertBatch('company_documents', docs, docs.length);

  // 4. financial_records
  const finRecs = (data.financialrecords || []).map((f) => ({
    id: objectIdToUuid(f._id),
    company_id: objectIdToUuid(f.companyId),
    record_number: f.recordNumber,
    type: f.type,
    category: f.category,
    description: f.description,
    reference_number: f.referenceNumber || null,
    transaction_date: String(f.transactionDate).slice(0, 10),
    currency: f.currency || 'AED',
    amount_aed: Number(f.amountAED),
    vat_rate: Number(f.vatRate ?? 5),
    vat_amount_aed: Number(f.vatAmountAED ?? 0),
    total_amount_aed: Number(f.totalAmountAED),
    vat_category: f.vatCategory || 'standard_5',
    deductible_for_ct: f.deductibleForCT ?? true,
    verification_status: f.verificationStatus || 'pending_review',
    anomaly_flags: f.anomalyFlags || [],
    reconciled: Boolean(f.reconciled),
    entry_history: f.entryHistory || [],
    deleted_at: f.deletedAt || null,
  }));
  await upsertBatch('financial_records', finRecs, finRecs.length);

  // 5. invoices & invoice_items
  const invoices = (data.invoices || []).map((inv) => ({
    id: objectIdToUuid(inv._id),
    company_id: objectIdToUuid(inv.companyId),
    customer_id: objectIdToUuid(inv.customerId),
    invoice_number: inv.invoiceNumber,
    issue_date: String(inv.issueDate).slice(0, 10),
    due_date: String(inv.dueDate).slice(0, 10),
    supplier_name: inv.supplierName,
    supplier_trn: inv.supplierTrn || null,
    supplier_address: inv.supplierAddress,
    customer_name: inv.customerName,
    customer_trn: inv.customerTrn || null,
    customer_address: inv.customerAddress,
    subtotal_aed: Number(inv.subtotalAED),
    discount_total_aed: Number(inv.discountTotalAED ?? 0),
    taxable_amount_aed: Number(inv.taxableAmountAED),
    vat_total_aed: Number(inv.vatTotalAED),
    grand_total_aed: Number(inv.grandTotalAED),
    currency: inv.currency || 'AED',
    rule_version: inv.ruleVersion || 'UAE-TAX-2025.1',
    status: inv.status || 'draft',
    notes: inv.notes || null,
    history: inv.history || [],
    deleted_at: inv.deletedAt || null,
  }));
  await upsertBatch('invoices', invoices, invoices.length);

  const invoiceItems: Record<string, unknown>[] = [];
  for (const inv of data.invoices || []) {
    const invUuid = objectIdToUuid(inv._id);
    (inv.items || []).forEach((it: Record<string, any>, idx: number) => {
      invoiceItems.push({
        id: objectIdToUuid(`${inv._id}-item-${idx}`),
        invoice_id: invUuid,
        line_order: idx + 1,
        description: it.description,
        quantity: Number(it.quantity),
        unit_price_aed: Number(it.unitPriceAED),
        discount_aed: Number(it.discountAED ?? 0),
        vat_rate: Number(it.vatRate ?? 5),
        taxable_amount_aed: Number(it.taxableAmountAED),
        vat_amount_aed: Number(it.vatAmountAED),
        line_total_aed: Number(it.lineTotalAED),
      });
    });
  }
  await upsertBatch('invoice_items', invoiceItems, invoiceItems.length);

  return report;
}

if (require.main === module) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: tsx src/scripts/migrateMongoToSupabase.ts <path-to-mongo-backup.json>');
    process.exit(1);
  }
  migrateMongoBackupToSupabase(target)
    .then((rep) => {
      console.log(JSON.stringify(rep, null, 2));
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}
