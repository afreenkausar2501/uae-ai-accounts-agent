import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { AuthRequest } from '../middleware/auth';
import { uploadDocument } from '../middleware/upload';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { extractDocumentContent } from '../document-processing/documentExtractor';
import { storeFileReference } from '../services/storageService';
import { createNotification, recordAudit } from '../services/auditService';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { CompanyDocumentType, DocumentExpiryStatus } from '../types/models';

const router = createAsyncRouter();

export function computeExpiryStatus(expiryDate?: Date | null): DocumentExpiryStatus {
  if (!expiryDate) return 'no_expiry';
  const daysRemaining = Math.ceil((expiryDate.getTime() - Date.now()) / 86400000);
  if (daysRemaining < 0) return 'expired';
  if (daysRemaining <= 30) return 'expiring_30';
  if (daysRemaining <= 60) return 'expiring_60';
  if (daysRemaining <= 90) return 'expiring_90';
  return 'valid';
}

function mapDoc(row: Record<string, any>) {
  const liveExpiry =
    row.status === 'renewed'
      ? 'renewed'
      : computeExpiryStatus(row.expiry_date ? new Date(row.expiry_date) : null);

  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    documentType: row.document_type,
    title: row.title,
    documentNumber: row.document_number ?? undefined,
    issueDate: row.issue_date ?? undefined,
    expiryDate: row.expiry_date ?? undefined,
    expiryStatus: liveExpiry,
    fileName: row.file_name,
    filePath: row.file_path,
    storageBucket: row.storage_bucket ?? undefined,
    mimeType: row.mime_type,
    fileSize: Number(row.file_size),
    status: row.status,
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('company_documents')
    .select('*, companies(id, name, emirate)')
    .is('deleted_at', null)
    .order('expiry_date', { ascending: true });

  assertNoDbError(error, 'List company documents');
  const enriched = (data || []).map(mapDoc);
  const filterBucket = typeof req.query.bucket === 'string' ? req.query.bucket : '';
  const filtered = filterBucket ? enriched.filter((d) => d.expiryStatus === filterBucket) : enriched;

  res.json({
    documents: filtered,
    summary: {
      expired: enriched.filter((d) => d.expiryStatus === 'expired').length,
      expiring30: enriched.filter((d) => d.expiryStatus === 'expiring_30').length,
      expiring60: enriched.filter((d) => d.expiryStatus === 'expiring_60').length,
      expiring90: enriched.filter((d) => d.expiryStatus === 'expiring_90').length,
      valid: enriched.filter((d) => d.expiryStatus === 'valid').length,
    },
  });
});

router.post('/upload', uploadDocument.single('file'), async (req: AuthRequest, res: Response) => {
  if (!req.file) throw new AppError('Document file is required.', 400);
  const { companyId, documentType, title, documentNumber, expiryDate } = req.body as {
    companyId: string;
    documentType: CompanyDocumentType;
    title?: string;
    documentNumber?: string;
    expiryDate?: string;
  };
  if (!companyId || !documentType) throw new AppError('companyId and documentType are required.', 400);

  const supabase = getSupabaseAdmin();
  const { data: company } = await supabase.from('companies').select('id, name').eq('id', companyId).is('deleted_at', null).maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const extracted = await extractDocumentContent(req.file.path, req.file.originalname);
  const stored = await storeFileReference(req.file.path, req.file.originalname, req.file.size, {
    kind: 'documents',
    companyId: company.id,
    contentType: req.file.mimetype,
  });

  const resolvedExpiry = expiryDate
    ? new Date(expiryDate)
    : extracted.detectedFields.expiryDate
      ? new Date(extracted.detectedFields.expiryDate)
      : undefined;

  const expiryStatus = computeExpiryStatus(resolvedExpiry);

  const { data: inserted, error } = await supabase
    .from('company_documents')
    .insert({
      company_id: company.id,
      document_type: documentType,
      title: title || req.file.originalname,
      document_number: documentNumber || extracted.detectedFields.tradeLicenseNumber || null,
      issue_date: extracted.detectedFields.issueDate || null,
      expiry_date: resolvedExpiry ? resolvedExpiry.toISOString().slice(0, 10) : null,
      expiry_status: expiryStatus,
      file_name: stored.fileName,
      file_path: stored.filePath,
      storage_bucket: stored.bucket || null,
      mime_type: req.file.mimetype,
      file_size: req.file.size,
      extracted_text: extracted.rawText.slice(0, 15000),
      extracted_fields: extracted.detectedFields,
      ocr_confidence: extracted.confidence,
    })
    .select('*')
    .single();
  assertNoDbError(error, 'Upload expiry document');

  if (documentType === 'trade_license' && resolvedExpiry) {
    await supabase
      .from('companies')
      .update({ trade_license_expiry: resolvedExpiry.toISOString().slice(0, 10) })
      .eq('id', company.id);
  }

  if (expiryStatus === 'expired' || expiryStatus === 'expiring_30') {
    await createNotification({
      companyId: company.id,
      module: 'expiry-documents',
      severity: expiryStatus === 'expired' ? 'critical' : 'warning',
      title: `${expiryStatus === 'expired' ? 'Expired' : 'Expiring Soon'}: ${inserted.title}`,
      message: `${company.name} document (${inserted.document_type}) expiry date: ${resolvedExpiry?.toISOString().slice(0, 10)}.`,
      linkPath: '/modules/expiry-documents',
    });
  }

  res.status(201).json({
    document: mapDoc(inserted),
    ocrExtracted: extracted.detectedFields,
    extractionMethod: extracted.extractionMethod,
  });
});

router.patch('/:id/status', async (req: AuthRequest, res: Response) => {
  const { status, expiryDate } = req.body as { status?: 'active' | 'archived' | 'renewed'; expiryDate?: string };
  const supabase = getSupabaseAdmin();
  const { data: doc, error: fetchErr } = await supabase
    .from('company_documents')
    .select('*')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(fetchErr, 'Fetch document');
  if (!doc) throw new AppError('Document not found', 404);

  const nextExpiry = expiryDate ? new Date(expiryDate) : doc.expiry_date ? new Date(doc.expiry_date) : null;
  const nextStatus = status || doc.status;
  const nextExpiryStatus = nextStatus === 'renewed' ? 'renewed' : computeExpiryStatus(nextExpiry);

  const { data: updated, error: updErr } = await supabase
    .from('company_documents')
    .update({
      ...(expiryDate ? { expiry_date: expiryDate.slice(0, 10) } : {}),
      status: nextStatus,
      expiry_status: nextExpiryStatus,
    })
    .eq('id', doc.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Update document expiry status');

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: doc.company_id,
    module: 'expiry-documents',
    action: 'UPDATE_DOCUMENT_EXPIRY_STATUS',
    entityType: 'CompanyDocument',
    entityId: doc.id,
    details: { status: nextStatus, expiryStatus: nextExpiryStatus },
    ipAddress: req.ip,
  });

  res.json({ document: mapDoc(updated) });
});

router.post('/report/:companyId', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: company } = await supabase
    .from('companies')
    .select('id, name')
    .eq('id', req.params.companyId)
    .is('deleted_at', null)
    .maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const { data: docsData } = await supabase
    .from('company_documents')
    .select('*')
    .eq('company_id', company.id)
    .is('deleted_at', null)
    .order('expiry_date', { ascending: true });
  const docs = docsData || [];

  const lines = docs.map((d) => {
    const expStr = d.expiry_date ? String(d.expiry_date).slice(0, 10) : 'No Expiry';
    const st = d.status === 'renewed' ? 'renewed' : computeExpiryStatus(d.expiry_date ? new Date(d.expiry_date) : null);
    return `- ${d.title} (${d.document_type}) | Expiry: ${expStr} | Status: ${st.toUpperCase()}`;
  });

  const reportDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'expiry-documents',
    sourceEntityType: 'Company',
    sourceEntityId: company.id,
    documentCategory: 'expiry_report',
    title: `Document Expiry Report - ${company.name}`,
    metadataRows: [
      { label: 'Company', value: company.name },
      { label: 'Total Documents', value: String(docs.length) },
    ],
    sections: [
      {
        heading: 'Document Expiry Register',
        body: lines.join('\n') || 'No documents uploaded for this company.',
      },
    ],
  });

  res.json({ reportDocumentId: reportDoc.id });
});

export default router;
