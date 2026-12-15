import fs from 'fs';
import path from 'path';
import { env } from '../config/env';
import { getSupabaseAdmin, getSupabaseStatus } from '../config/supabase';
import { AppError } from '../middleware/errorHandler';

export type StorageBucketKind = 'documents' | 'generated' | 'stamps';

export interface StoredFileMeta {
  driver: 'supabase' | 'local';
  bucket?: string;
  fileName: string;
  filePath: string;
  size: number;
}

function getBucketName(kind: StorageBucketKind): string {
  return env.supabaseBuckets[kind];
}

export function resolveSafeStoragePath(filePath: string): string {
  const resolved = path.resolve(filePath);
  const allowedRoots = [
    path.resolve(env.uploadDir),
    path.resolve(env.generatedDir),
    path.resolve(env.stampsDir),
    path.resolve(env.backupsDir),
  ];

  const isInsideAllowedRoot = allowedRoots.some((root) => resolved.startsWith(root + path.sep) || resolved === root);
  if (!isInsideAllowedRoot) {
    throw new AppError('Access denied: invalid file storage path', 403);
  }
  if (!fs.existsSync(resolved)) {
    throw new AppError('Requested file was not found in storage', 404);
  }
  return resolved;
}

export async function storeFileReference(
  localFilePath: string,
  fileName: string,
  size: number,
  options?: { kind?: StorageBucketKind; companyId?: string; contentType?: string }
): Promise<StoredFileMeta> {
  const kind = options?.kind || 'documents';
  const status = getSupabaseStatus();

  if (env.storageDriver === 'supabase' && status.configured) {
    const supabase = getSupabaseAdmin();
    const bucket = getBucketName(kind);
    const cleanName = path.basename(localFilePath);
    const objectKey = options?.companyId ? `${options.companyId}/${cleanName}` : `shared/${cleanName}`;
    const fileBuffer = fs.readFileSync(localFilePath);

    const { error } = await supabase.storage.from(bucket).upload(objectKey, fileBuffer, {
      contentType: options?.contentType || 'application/octet-stream',
      upsert: true,
    });

    if (!error) {
      return {
        driver: 'supabase',
        bucket,
        fileName,
        filePath: objectKey,
        size,
      };
    }
  }

  return {
    driver: 'local',
    fileName,
    filePath: path.resolve(localFilePath),
    size,
  };
}

export async function readStoredFileBuffer(params: {
  filePath: string;
  storageBucket?: string;
}): Promise<Buffer> {
  if (params.storageBucket && getSupabaseStatus().configured) {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.storage.from(params.storageBucket).download(params.filePath);
    if (!error && data) {
      const arrayBuf = await data.arrayBuffer();
      return Buffer.from(arrayBuf);
    }
  }

  const safePath = resolveSafeStoragePath(params.filePath);
  return fs.readFileSync(safePath);
}

export async function createPrivateSignedUrl(params: {
  filePath: string;
  storageBucket?: string;
}): Promise<string | null> {
  if (!params.storageBucket || !getSupabaseStatus().configured) {
    return null;
  }
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage
    .from(params.storageBucket)
    .createSignedUrl(params.filePath, env.supabaseSignedUrlTtlSeconds);
  if (error || !data?.signedUrl) {
    return null;
  }
  return data.signedUrl;
}
