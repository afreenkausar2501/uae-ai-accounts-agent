import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { env } from '../config/env';
import { AppError } from './errorHandler';

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.csv',
  '.xlsx',
  '.xls',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
]);

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'text/csv',
  'application/csv',
  'text/plain',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/octet-stream',
]);

export function ensureStorageDirectories(): void {
  for (const dir of [env.uploadDir, env.generatedDir, env.stampsDir, env.backupsDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function createMulterStorage(destinationDir: string) {
  return multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureStorageDirectories();
      cb(null, destinationDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const safeBase = path
        .basename(file.originalname, ext)
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 40);
      const unique = crypto.randomBytes(6).toString('hex');
      cb(null, `${Date.now()}_${unique}_${safeBase}${ext}`);
    },
  });
}

export const uploadDocument = multer({
  storage: createMulterStorage(env.uploadDir),
  limits: {
    fileSize: env.maxFileSizeMb * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext) || !ALLOWED_MIME_TYPES.has(file.mimetype)) {
      cb(
        new AppError(
          `Unsupported file type (${ext} / ${file.mimetype}). Allowed: PDF, DOCX, XLSX, XLS, CSV, PNG, JPG, JPEG, WEBP.`,
          400
        )
      );
      return;
    }
    cb(null, true);
  },
});

export const uploadMultipleDocuments = uploadDocument.fields([
  { name: 'files', maxCount: 20 },
  { name: 'file', maxCount: 1 },
]);

export const uploadStampImage = multer({
  storage: createMulterStorage(env.stampsDir),
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!['.png', '.jpg', '.jpeg'].includes(ext)) {
      cb(new AppError('Stamp and signature images must be PNG or JPG files.', 400));
      return;
    }
    cb(null, true);
  },
});
