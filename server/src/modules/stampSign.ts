import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { AuthRequest } from '../middleware/auth';
import { uploadStampImage } from '../middleware/upload';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapGeneratedDocument, toCompanyRef } from '../db/mappers';
import { applyStampAndSignatureToPdf } from '../services/pdfGenerator';
import { storeFileReference } from '../services/storageService';
import { recordAudit } from '../services/auditService';

const router = createAsyncRouter();

router.get('/assets', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let stampQ = supabase.from('company_stamps').select('*, companies(id, name)').is('deleted_at', null).order('created_at', { ascending: false });
  let sigQ = supabase.from('company_signatures').select('*, companies(id, name)').is('deleted_at', null).order('created_at', { ascending: false });

  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    stampQ = stampQ.eq('company_id', req.query.companyId);
    sigQ = sigQ.eq('company_id', req.query.companyId);
  }

  const [stampRes, sigRes] = await Promise.all([stampQ, sigQ]);
  assertNoDbError(stampRes.error, 'List company stamps');
  assertNoDbError(sigRes.error, 'List company signatures');

  const assets = [
    ...(stampRes.data || []).map((s) => ({
      _id: s.id,
      id: s.id,
      companyId: s.companies ? toCompanyRef(s.companies) : s.company_id,
      assetType: 'stamp',
      label: s.label,
      fileName: s.file_name,
      isActive: Boolean(s.is_active),
      createdAt: s.created_at,
    })),
    ...(sigRes.data || []).map((s) => ({
      _id: s.id,
      id: s.id,
      companyId: s.companies ? toCompanyRef(s.companies) : s.company_id,
      assetType: 'signature',
      label: s.label,
      authorizedPersonName: s.authorized_person_name ?? undefined,
      authorizedRole: s.authorized_role ?? undefined,
      fileName: s.file_name,
      isActive: Boolean(s.is_active),
      createdAt: s.created_at,
    })),
  ];

  res.json({ assets });
});

router.get('/documents', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('generated_documents')
    .select('*, companies(id, name)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(100);
  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List generated documents');
  res.json({ documents: (data || []).map(mapGeneratedDocument) });
});

router.post('/assets', uploadStampImage.single('file'), async (req: AuthRequest, res: Response) => {
  if (!req.file) throw new AppError('PNG or JPG image file is required.', 400);
  const { companyId, assetType, label, authorizedPersonName, authorizedRole } = req.body as {
    companyId: string;
    assetType: 'stamp' | 'signature';
    label: string;
    authorizedPersonName?: string;
    authorizedRole?: string;
  };
  if (!companyId || !assetType || !label) {
    throw new AppError('companyId, assetType, and label are required.', 400);
  }

  const supabase = getSupabaseAdmin();
  const { data: company } = await supabase.from('companies').select('id').eq('id', companyId).is('deleted_at', null).maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const stored = await storeFileReference(req.file.path, req.file.originalname, req.file.size, {
    kind: 'stamps',
    companyId: company.id,
    contentType: req.file.mimetype,
  });

  const { data: asset, error } =
    assetType === 'stamp'
      ? await supabase
          .from('company_stamps')
          .insert({
            company_id: company.id,
            label,
            file_name: stored.fileName,
            file_path: stored.filePath,
            storage_bucket: stored.bucket || null,
            mime_type: req.file.mimetype,
            uploaded_by: req.admin!.id,
          })
          .select('*')
          .single()
      : await supabase
          .from('company_signatures')
          .insert({
            company_id: company.id,
            label,
            authorized_person_name: authorizedPersonName || null,
            authorized_role: authorizedRole || null,
            file_name: stored.fileName,
            file_path: stored.filePath,
            storage_bucket: stored.bucket || null,
            mime_type: req.file.mimetype,
            uploaded_by: req.admin!.id,
          })
          .select('*')
          .single();
  assertNoDbError(error, `Upload ${assetType}`);

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: company.id,
    module: 'stamp-sign',
    action: `UPLOAD_${assetType.toUpperCase()}`,
    entityType: assetType === 'stamp' ? 'CompanyStamp' : 'CompanySignature',
    entityId: asset.id,
    ipAddress: req.ip,
  });

  res.status(201).json({
    asset: {
      ...asset,
      _id: asset.id,
      assetType,
      authorizedPersonName: asset.authorized_person_name ?? undefined,
    },
  });
});

router.post('/apply', async (req: AuthRequest, res: Response) => {
  const {
    generatedDocumentId,
    stampId,
    signatureId,
    stampPos,
    signaturePos,
    templateName,
    explicitAdminApproval,
  } = req.body as {
    generatedDocumentId: string;
    stampId?: string;
    signatureId?: string;
    stampPos?: { x: number; y: number; width: number; height: number; page?: number };
    signaturePos?: { x: number; y: number; width: number; height: number; page?: number };
    templateName?: string;
    explicitAdminApproval: boolean;
  };

  if (!explicitAdminApproval) {
    throw new AppError('Explicit administrator approval is required before applying a company stamp or authorized signature.', 400);
  }
  if (!stampId && !signatureId) {
    throw new AppError('Select at least one authorized stamp or signature image.', 400);
  }

  const supabase = getSupabaseAdmin();
  const { data: sourceDoc, error: docErr } = await supabase
    .from('generated_documents')
    .select('*')
    .eq('id', generatedDocumentId)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(docErr, 'Fetch source generated document');
  if (!sourceDoc) throw new AppError('Source PDF document not found', 404);

  const { data: pendingApproval } = await supabase
    .from('approvals')
    .select('id')
    .eq('entity_id', sourceDoc.source_entity_id)
    .eq('status', 'pending')
    .is('deleted_at', null)
    .maybeSingle();

  if (pendingApproval) {
    throw new AppError('Cannot stamp or sign a document whose approval request is still pending.', 400);
  }

  const [stampRes, sigRes] = await Promise.all([
    stampId
      ? supabase.from('company_stamps').select('*').eq('id', stampId).eq('is_active', true).is('deleted_at', null).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    signatureId
      ? supabase.from('company_signatures').select('*').eq('id', signatureId).eq('is_active', true).is('deleted_at', null).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (stampId && !stampRes.data) throw new AppError('Authorized stamp not found or inactive.', 404);
  if (signatureId && !sigRes.data) throw new AppError('Authorized signature not found or inactive.', 404);

  const finalDoc = await applyStampAndSignatureToPdf({
    companyId: sourceDoc.company_id,
    sourcePdfPath: sourceDoc.file_path,
    sourceStorageBucket: sourceDoc.storage_bucket || undefined,
    sourceEntityType: sourceDoc.source_entity_type,
    sourceEntityId: sourceDoc.source_entity_id,
    stampFile: stampRes.data
      ? {
          id: stampRes.data.id,
          filePath: stampRes.data.file_path,
          storageBucket: stampRes.data.storage_bucket || undefined,
          fileName: stampRes.data.file_name,
        }
      : undefined,
    signatureFile: sigRes.data
      ? {
          id: sigRes.data.id,
          filePath: sigRes.data.file_path,
          storageBucket: sigRes.data.storage_bucket || undefined,
          fileName: sigRes.data.file_name,
        }
      : undefined,
    stampPos,
    signaturePos,
    approverName: req.admin!.name,
    approverId: req.admin!.id,
    title: `${sourceDoc.title} (Stamped & Signed)`,
    templateName,
  });

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: sourceDoc.company_id,
    module: 'stamp-sign',
    action: 'APPLY_STAMP_AND_SIGNATURE',
    entityType: 'GeneratedDocument',
    entityId: finalDoc.id,
    details: { sourceDocumentId: sourceDoc.id, stampId, signatureId },
    ipAddress: req.ip,
  });

  res.status(201).json({ document: finalDoc });
});

export default router;
