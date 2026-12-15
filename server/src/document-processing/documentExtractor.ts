import fs from 'fs';
import path from 'path';
import { parse as parseCsv } from 'csv-parse/sync';
import * as XLSX from 'xlsx';
import pdfParse from 'pdf-parse';
import { createWorker } from 'tesseract.js';

export interface ExtractedDocumentResult {
  fileName: string;
  extension: string;
  extractionMethod: 'csv' | 'xlsx' | 'pdf_text' | 'ocr';
  rawText: string;
  rows: Record<string, unknown>[];
  detectedFields: {
    trn?: string;
    iban?: string;
    tradeLicenseNumber?: string;
    expiryDate?: string;
    issueDate?: string;
    emails: string[];
    amountsAED: number[];
    dates: string[];
  };
  confidence: number;
}

function normalizeDateCandidate(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const dmy = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    const [, d, m, y] = dmy;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return undefined;
}

export function extractStructuredFieldsFromText(text: string): ExtractedDocumentResult['detectedFields'] {
  const trnMatch = text.match(/\b(100\d{12})\b/);
  const ibanMatch = text.match(/\b(AE\d{21})\b/i);
  const licenseMatch = text.match(/(?:Trade\s*License\s*(?:No|Number|#)?|License\s*(?:No|Number|#)?)\s*[:\-]?\s*([A-Z0-9\-\/]{4,24})/i);

  const expiryContextMatch = text.match(
    /(?:Expiry\s*Date|Valid\s*Until|Expires\s*On|Expiration)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i
  );
  const issueContextMatch = text.match(
    /(?:Issue\s*Date|Issued\s*On|Date\s*of\s*Issue)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i
  );

  const emails = Array.from(new Set(text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []));
  const dateMatches = text.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})\b/g) || [];
  const dates = Array.from(
    new Set(dateMatches.map((d) => normalizeDateCandidate(d)).filter((d): d is string => Boolean(d)))
  );

  const amountMatches = text.match(/(?:AED\s*)?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?/gi) || [];
  const amountsAED = amountMatches
    .map((m) => Number(m.replace(/AED|\s|,/gi, '')))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 1e11)
    .slice(0, 50);

  return {
    trn: trnMatch?.[1],
    iban: ibanMatch?.[1]?.toUpperCase(),
    tradeLicenseNumber: licenseMatch?.[1]?.trim(),
    expiryDate: expiryContextMatch ? normalizeDateCandidate(expiryContextMatch[1]) : undefined,
    issueDate: issueContextMatch ? normalizeDateCandidate(issueContextMatch[1]) : undefined,
    emails,
    amountsAED,
    dates,
  };
}

export async function extractDocumentContent(filePath: string, originalName?: string): Promise<ExtractedDocumentResult> {
  const ext = path.extname(originalName || filePath).toLowerCase();
  const fileName = originalName || path.basename(filePath);

  if (ext === '.csv') {
    const raw = fs.readFileSync(filePath, 'utf8');
    const rows = parseCsv(raw, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
    }) as Record<string, unknown>[];
    return {
      fileName,
      extension: ext,
      extractionMethod: 'csv',
      rawText: raw,
      rows,
      detectedFields: extractStructuredFieldsFromText(raw),
      confidence: 0.98,
    };
  }

  if (ext === '.xlsx' || ext === '.xls') {
    const workbook = XLSX.readFile(filePath);
    const firstSheet = workbook.SheetNames[0];
    const sheet = workbook.Sheets[firstSheet];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
    const rawText = rows.map((r) => Object.values(r).join(' | ')).join('\n');
    return {
      fileName,
      extension: ext,
      extractionMethod: 'xlsx',
      rawText,
      rows,
      detectedFields: extractStructuredFieldsFromText(rawText),
      confidence: 0.97,
    };
  }

  if (ext === '.pdf') {
    const buffer = fs.readFileSync(filePath);
    const parsed = await pdfParse(buffer);
    const rawText = (parsed.text || '').trim();
    return {
      fileName,
      extension: ext,
      extractionMethod: 'pdf_text',
      rawText,
      rows: [],
      detectedFields: extractStructuredFieldsFromText(rawText),
      confidence: rawText.length > 20 ? 0.9 : 0.45,
    };
  }

  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    const worker = await createWorker('eng');
    try {
      const result = await worker.recognize(filePath);
      const rawText = (result.data.text || '').trim();
      const confidence = typeof result.data.confidence === 'number' ? Number((result.data.confidence / 100).toFixed(2)) : 0.75;
      return {
        fileName,
        extension: ext,
        extractionMethod: 'ocr',
        rawText,
        rows: [],
        detectedFields: extractStructuredFieldsFromText(rawText),
        confidence,
      };
    } finally {
      await worker.terminate();
    }
  }

  throw new Error(`Unsupported document extension: ${ext}`);
}
