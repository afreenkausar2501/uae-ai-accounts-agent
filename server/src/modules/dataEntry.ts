import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { uploadDocument } from '../middleware/upload';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapCompany, mapCustomerOrSupplier, mapFinancialRecord } from '../db/mappers';
import { generateCode } from '../utils/idGenerator';
import { recordAudit } from '../services/auditService';
import { extractDocumentContent } from '../document-processing/documentExtractor';
import { callConfiguredLLM, getAIStatus } from '../ai/llmProvider';
import { storeFileReference } from '../services/storageService';

const router = createAsyncRouter();

const companySchema = z.object({
  name: z.string().min(2),
  legalName: z.string().optional(),
  trn: z.string().optional(),
  corporateTaxTrn: z.string().optional(),
  tradeLicenseNumber: z.string().min(2),
  tradeLicenseAuthority: z.string().optional(),
  tradeLicenseExpiry: z.string().optional(),
  emirate: z.enum(['Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah']).default('Dubai'),
  address: z.string().min(3),
  poBox: z.string().optional(),
  email: z.string().email(),
  phone: z.string().min(5),
  website: z.string().optional(),
  businessActivity: z.string().optional(),
  financialYearEndMonth: z.coerce.number().min(1).max(12).default(12),
  vatRegistered: z.boolean().default(false),
  ctRegistered: z.boolean().default(false),
});

const financialRecordSchema = z.object({
  companyId: z.string().min(1),
  type: z.enum(['income', 'expense', 'asset', 'liability', 'equity']),
  category: z.string().min(1),
  description: z.string().min(1),
  referenceNumber: z.string().optional(),
  transactionDate: z.string().min(4),
  amountAED: z.coerce.number().min(0),
  vatRate: z.coerce.number().min(0).max(100).default(5),
  vatCategory: z.enum(['standard_5', 'zero_rated', 'exempt', 'out_of_scope']).default('standard_5'),
  deductibleForCT: z.boolean().default(true),
  counterpartyName: z.string().optional(),
  counterpartyTrn: z.string().optional(),
});

const counterpartySchema = z.object({
  companyId: z.string().min(1),
  name: z.string().min(1),
  trn: z.string().optional(),
  email: z.string().email().optional().or(z.literal('')),
  phone: z.string().optional(),
  address: z.string().optional(),
  emirate: z.string().optional(),
  paymentTermsDays: z.coerce.number().min(0).optional(),
  category: z.string().optional(),
});

// Companies CRUD (with optional search & pagination)
router.get('/companies', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const limit = Math.min(Number(req.query.limit || 200), 500);
  const offset = Math.max(Number(req.query.offset || 0), 0);

  let query = supabase
    .from('companies')
    .select('*')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (search) {
    const p = `%${search}%`;
    query = query.or(`name.ilike.${p},trn.ilike.${p},trade_license_number.ilike.${p}`);
  }

  const { data, error } = await query;
  assertNoDbError(error, 'List companies');
  res.json({ companies: (data || []).map(mapCompany) });
});

router.post('/companies', validateBody(companySchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof companySchema>;
  const supabase = getSupabaseAdmin();

  const { data: inserted, error } = await supabase
    .from('companies')
    .insert({
      company_code: generateCode('COMP'),
      name: data.name,
      legal_name: data.legalName || null,
      trn: data.trn || null,
      corporate_tax_trn: data.corporateTaxTrn || null,
      trade_license_number: data.tradeLicenseNumber,
      trade_license_authority: data.tradeLicenseAuthority || null,
      trade_license_expiry: data.tradeLicenseExpiry || null,
      emirate: data.emirate,
      address: data.address,
      po_box: data.poBox || null,
      email: data.email.toLowerCase(),
      phone: data.phone,
      website: data.website || null,
      business_activity: data.businessActivity || null,
      financial_year_end_month: data.financialYearEndMonth,
      vat_registered: data.vatRegistered,
      ct_registered: data.ctRegistered,
      entry_history: [
        {
          action: 'CREATED',
          changedBy: req.admin!.email,
          changedAt: new Date().toISOString(),
          summary: `Company ${data.name} created`,
        },
      ],
    })
    .select('*')
    .single();

  assertNoDbError(error, 'Create company');
  const company = mapCompany(inserted);

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: company.id,
    module: 'data-entry',
    action: 'CREATE_COMPANY',
    entityType: 'Company',
    entityId: company.id,
    ipAddress: req.ip,
  });

  res.status(201).json({ company });
});

router.put('/companies/:id', validateBody(companySchema.partial()), async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: existing, error: fetchErr } = await supabase
    .from('companies')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();

  assertNoDbError(fetchErr, 'Fetch company');
  if (!existing) throw new AppError('Company not found', 404);

  const updates = req.body as Partial<z.infer<typeof companySchema>>;
  const history = Array.isArray(existing.entry_history) ? [...existing.entry_history] : [];
  history.push({
    action: 'UPDATED',
    changedBy: req.admin!.email,
    changedAt: new Date().toISOString(),
    summary: `Updated fields: ${Object.keys(updates).join(', ')}`,
  });

  const dbPayload: Record<string, unknown> = { entry_history: history };
  if (updates.name !== undefined) dbPayload.name = updates.name;
  if (updates.legalName !== undefined) dbPayload.legal_name = updates.legalName;
  if (updates.trn !== undefined) dbPayload.trn = updates.trn;
  if (updates.corporateTaxTrn !== undefined) dbPayload.corporate_tax_trn = updates.corporateTaxTrn;
  if (updates.tradeLicenseNumber !== undefined) dbPayload.trade_license_number = updates.tradeLicenseNumber;
  if (updates.tradeLicenseAuthority !== undefined) dbPayload.trade_license_authority = updates.tradeLicenseAuthority;
  if (updates.tradeLicenseExpiry !== undefined) dbPayload.trade_license_expiry = updates.tradeLicenseExpiry || null;
  if (updates.emirate !== undefined) dbPayload.emirate = updates.emirate;
  if (updates.address !== undefined) dbPayload.address = updates.address;
  if (updates.poBox !== undefined) dbPayload.po_box = updates.poBox;
  if (updates.email !== undefined) dbPayload.email = updates.email.toLowerCase();
  if (updates.phone !== undefined) dbPayload.phone = updates.phone;
  if (updates.website !== undefined) dbPayload.website = updates.website;
  if (updates.businessActivity !== undefined) dbPayload.business_activity = updates.businessActivity;
  if (updates.financialYearEndMonth !== undefined) dbPayload.financial_year_end_month = updates.financialYearEndMonth;
  if (updates.vatRegistered !== undefined) dbPayload.vat_registered = updates.vatRegistered;
  if (updates.ctRegistered !== undefined) dbPayload.ct_registered = updates.ctRegistered;

  const { data: updated, error: updErr } = await supabase
    .from('companies')
    .update(dbPayload)
    .eq('id', req.params.id)
    .select('*')
    .single();

  assertNoDbError(updErr, 'Update company');
  const company = mapCompany(updated);

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: company.id,
    module: 'data-entry',
    action: 'UPDATE_COMPANY',
    entityType: 'Company',
    entityId: company.id,
    details: { fields: Object.keys(updates) },
    ipAddress: req.ip,
  });

  res.json({ company });
});

router.delete('/companies/:id', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('companies')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .select('id')
    .maybeSingle();

  assertNoDbError(error, 'Archive company');
  if (!data) throw new AppError('Company not found', 404);
  res.json({ message: 'Company archived (soft deleted)' });
});

// Financial Records CRUD
router.get('/financial-records', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('financial_records')
    .select('*, companies(id, name, trn)')
    .is('deleted_at', null)
    .order('transaction_date', { ascending: false })
    .limit(300);

  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  if (typeof req.query.type === 'string' && req.query.type) {
    query = query.eq('type', req.query.type);
  }

  const { data, error } = await query;
  assertNoDbError(error, 'List financial records');
  res.json({ records: (data || []).map(mapFinancialRecord) });
});

router.post('/financial-records', validateBody(financialRecordSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof financialRecordSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company, error: compErr } = await supabase
    .from('companies')
    .select('id')
    .eq('id', data.companyId)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(compErr, 'Lookup company');
  if (!company) throw new AppError('Referenced company not found', 404);

  const effectiveRate = data.vatCategory === 'standard_5' ? data.vatRate : 0;
  const vatAmountAED = Number(((data.amountAED * effectiveRate) / 100).toFixed(2));
  const totalAmountAED = Number((data.amountAED + vatAmountAED).toFixed(2));

  const { data: inserted, error } = await supabase
    .from('financial_records')
    .insert({
      company_id: company.id,
      record_number: generateCode('FIN'),
      type: data.type,
      category: data.category,
      description: data.description,
      reference_number: data.referenceNumber || null,
      transaction_date: data.transactionDate.slice(0, 10),
      amount_aed: data.amountAED,
      vat_rate: effectiveRate,
      vat_amount_aed: vatAmountAED,
      total_amount_aed: totalAmountAED,
      vat_category: data.vatCategory,
      deductible_for_ct: data.deductibleForCT,
      counterparty_name: data.counterpartyName || null,
      counterparty_trn: data.counterpartyTrn || null,
      entry_history: [
        {
          action: 'CREATED',
          changedBy: req.admin!.email,
          changedAt: new Date().toISOString(),
          summary: `Entered ${data.type} record (${totalAmountAED} AED)`,
        },
      ],
    })
    .select('*')
    .single();

  assertNoDbError(error, 'Create financial record');
  const record = mapFinancialRecord(inserted);

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: company.id,
    module: 'data-entry',
    action: 'CREATE_FINANCIAL_RECORD',
    entityType: 'FinancialRecord',
    entityId: record.id,
    ipAddress: req.ip,
  });

  res.status(201).json({ record });
});

router.put('/financial-records/:id', validateBody(financialRecordSchema.partial()), async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: existing, error: fetchErr } = await supabase
    .from('financial_records')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();

  assertNoDbError(fetchErr, 'Fetch financial record');
  if (!existing) throw new AppError('Financial record not found', 404);

  const updates = req.body as Partial<z.infer<typeof financialRecordSchema>>;
  const amountAED = updates.amountAED ?? Number(existing.amount_aed);
  const vatCategory = updates.vatCategory ?? existing.vat_category;
  const rawRate = updates.vatRate ?? Number(existing.vat_rate);
  const effectiveRate = vatCategory === 'standard_5' ? rawRate : 0;
  const vatAmountAED = Number(((amountAED * effectiveRate) / 100).toFixed(2));
  const totalAmountAED = Number((amountAED + vatAmountAED).toFixed(2));

  const history = Array.isArray(existing.entry_history) ? [...existing.entry_history] : [];
  history.push({
    action: 'UPDATED',
    changedBy: req.admin!.email,
    changedAt: new Date().toISOString(),
    summary: `Updated financial record (${totalAmountAED} AED)`,
  });

  const { data: updated, error: updErr } = await supabase
    .from('financial_records')
    .update({
      ...(updates.type !== undefined ? { type: updates.type } : {}),
      ...(updates.category !== undefined ? { category: updates.category } : {}),
      ...(updates.description !== undefined ? { description: updates.description } : {}),
      ...(updates.referenceNumber !== undefined ? { reference_number: updates.referenceNumber } : {}),
      ...(updates.transactionDate !== undefined ? { transaction_date: updates.transactionDate.slice(0, 10) } : {}),
      ...(updates.deductibleForCT !== undefined ? { deductible_for_ct: updates.deductibleForCT } : {}),
      amount_aed: amountAED,
      vat_rate: effectiveRate,
      vat_amount_aed: vatAmountAED,
      total_amount_aed: totalAmountAED,
      vat_category: vatCategory,
      entry_history: history,
    })
    .eq('id', req.params.id)
    .select('*')
    .single();

  assertNoDbError(updErr, 'Update financial record');
  res.json({ record: mapFinancialRecord(updated) });
});

// Customers & Suppliers
router.get('/customers', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('customers')
    .select('*, companies(id, name)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List customers');
  res.json({ customers: (data || []).map(mapCustomerOrSupplier) });
});

router.post('/customers', validateBody(counterpartySchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof counterpartySchema>;
  const supabase = getSupabaseAdmin();
  const { data: inserted, error } = await supabase
    .from('customers')
    .insert({
      company_id: data.companyId,
      name: data.name,
      trn: data.trn || null,
      email: data.email ? data.email.toLowerCase() : null,
      phone: data.phone || null,
      address: data.address || null,
      emirate: data.emirate || null,
      payment_terms_days: data.paymentTermsDays ?? 30,
    })
    .select('*')
    .single();
  assertNoDbError(error, 'Create customer');
  res.status(201).json({ customer: mapCustomerOrSupplier(inserted) });
});

router.get('/suppliers', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('suppliers')
    .select('*, companies(id, name)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List suppliers');
  res.json({ suppliers: (data || []).map(mapCustomerOrSupplier) });
});

router.post('/suppliers', validateBody(counterpartySchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof counterpartySchema>;
  const supabase = getSupabaseAdmin();
  const { data: inserted, error } = await supabase
    .from('suppliers')
    .insert({
      company_id: data.companyId,
      name: data.name,
      trn: data.trn || null,
      email: data.email ? data.email.toLowerCase() : null,
      phone: data.phone || null,
      address: data.address || null,
      emirate: data.emirate || null,
      category: data.category || null,
    })
    .select('*')
    .single();
  assertNoDbError(error, 'Create supplier');
  res.status(201).json({ supplier: mapCustomerOrSupplier(inserted) });
});

// Upload Excel / CSV / PDF / Image for AI-assisted extraction & suggestions
router.post('/extract-upload', uploadDocument.single('file'), async (req: AuthRequest, res: Response) => {
  if (!req.file) throw new AppError('Please upload a PDF, CSV, Excel, or image file.', 400);

  const extracted = await extractDocumentContent(req.file.path, req.file.originalname);
  const stored = await storeFileReference(req.file.path, req.file.originalname, req.file.size, {
    kind: 'documents',
    companyId: req.body.companyId || undefined,
    contentType: req.file.mimetype,
  });

  let savedDocId: string | null = null;
  if (req.body.companyId) {
    const supabase = getSupabaseAdmin();
    const { data: doc, error } = await supabase
      .from('company_documents')
      .insert({
        company_id: req.body.companyId,
        document_type: req.body.documentType || 'other',
        title: req.file.originalname,
        document_number: extracted.detectedFields.tradeLicenseNumber || null,
        expiry_date: extracted.detectedFields.expiryDate || null,
        file_name: stored.fileName,
        file_path: stored.filePath,
        storage_bucket: stored.bucket || null,
        mime_type: req.file.mimetype,
        file_size: req.file.size,
        extracted_text: extracted.rawText.slice(0, 15000),
        extracted_fields: extracted.detectedFields,
        ocr_confidence: extracted.confidence,
      })
      .select('id')
      .single();
    assertNoDbError(error, 'Save extracted company document');
    savedDocId = doc?.id || null;
  }

  const aiStatus = getAIStatus();
  let llmSuggestions: Record<string, unknown> | null = null;
  let aiMode: 'llm' | 'deterministic_fallback' = 'deterministic_fallback';

  if (aiStatus.configured && extracted.rawText) {
    const llmResp = await callConfiguredLLM({
      systemPrompt:
        'Extract UAE accounting/company fields as JSON with keys: companyName, trn, tradeLicenseNumber, emirate, address, email, phone, expiryDate, transactions (array of {date, description, type, amountAED, vatRate}). Return valid JSON only.',
      userPrompt: extracted.rawText.slice(0, 8000),
      jsonMode: true,
    });
    if (llmResp.executionMode === 'llm' && llmResp.text) {
      try {
        llmSuggestions = JSON.parse(llmResp.text) as Record<string, unknown>;
        aiMode = 'llm';
      } catch {
        llmSuggestions = null;
      }
    }
  }

  res.json({
    fileName: req.file.originalname,
    extractionMethod: extracted.extractionMethod,
    confidence: extracted.confidence,
    aiMode,
    aiStatusMessage: aiStatus.message,
    detectedFields: extracted.detectedFields,
    llmSuggestions,
    rowsPreview: extracted.rows.slice(0, 50),
    totalRows: extracted.rows.length,
    rawTextPreview: extracted.rawText.slice(0, 1500),
    savedDocumentId: savedDocId,
  });
});

// Bulk import parsed rows into financial_records
router.post('/import-rows', async (req: AuthRequest, res: Response) => {
  const { companyId, rows, sourceFileName } = req.body as {
    companyId: string;
    rows: Array<Record<string, unknown>>;
    sourceFileName?: string;
  };
  if (!companyId || !Array.isArray(rows) || rows.length === 0) {
    throw new AppError('companyId and non-empty rows array are required.', 400);
  }

  const supabase = getSupabaseAdmin();
  const { data: company } = await supabase.from('companies').select('id').eq('id', companyId).is('deleted_at', null).maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const toInsert: Record<string, unknown>[] = [];
  for (const row of rows.slice(0, 200)) {
    const rawAmount = Number(row.amountAED ?? row.amount ?? row.Amount ?? row.total ?? 0);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) continue;
    const rawType = String(row.type ?? row.Type ?? 'expense').toLowerCase();
    const type: 'income' | 'expense' =
      rawType.includes('inc') || rawType.includes('sale') || rawType.includes('cred') ? 'income' : 'expense';
    const vatRate = Number(row.vatRate ?? row.VAT ?? 5);
    const vatAmountAED = Number(((rawAmount * vatRate) / 100).toFixed(2));
    const txDate = new Date(String(row.transactionDate ?? row.date ?? row.Date ?? new Date().toISOString()));

    toInsert.push({
      company_id: company.id,
      record_number: generateCode('FIN'),
      type,
      category: String(row.category ?? row.Category ?? 'General'),
      description: String(row.description ?? row.Description ?? 'Imported transaction'),
      reference_number: row.reference ? String(row.reference) : null,
      transaction_date: (Number.isNaN(txDate.getTime()) ? new Date() : txDate).toISOString().slice(0, 10),
      amount_aed: rawAmount,
      vat_rate: vatRate,
      vat_amount_aed: vatAmountAED,
      total_amount_aed: Number((rawAmount + vatAmountAED).toFixed(2)),
      source_file_name: sourceFileName || 'bulk-import',
      entry_history: [{ action: 'IMPORTED', changedBy: req.admin!.email, changedAt: new Date().toISOString(), summary: 'Imported from uploaded file' }],
    });
  }

  const inserted = toInsert.length
    ? await supabase.from('financial_records').insert(toInsert).select('*')
    : { data: [], error: null };
  assertNoDbError(inserted.error, 'Bulk import financial records');

  res.status(201).json({
    importedCount: (inserted.data || []).length,
    records: (inserted.data || []).map(mapFinancialRecord),
  });
});

export default router;
