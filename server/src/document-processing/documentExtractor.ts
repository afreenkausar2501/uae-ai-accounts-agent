import fs from 'fs';
import path from 'path';
import { parse as parseCsv } from 'csv-parse/sync';
import * as XLSX from 'xlsx';
import pdfParse from 'pdf-parse';
import mammoth from 'mammoth';
import { createWorker } from 'tesseract.js';
import { callConfiguredLLM, getAIStatus } from '../ai/llmProvider';
import { CompanyDocumentType } from '../types/models';

export interface ParsedBankOrLedgerRow {
  date: string;
  description: string;
  reference?: string;
  direction: 'debit' | 'credit';
  type: 'income' | 'expense';
  amountAED: number;
  vatRate: number;
  vatAmountAED?: number;
  category?: string;
}

export interface DetectedDocumentFields {
  companyName?: string;
  trn?: string;
  corporateTaxTrn?: string;
  iban?: string;
  tradeLicenseNumber?: string;
  invoiceNumber?: string;
  emirate?: 'Abu Dhabi' | 'Dubai' | 'Sharjah' | 'Ajman' | 'Umm Al Quwain' | 'Ras Al Khaimah' | 'Fujairah';
  address?: string;
  expiryDate?: string;
  issueDate?: string;
  registrationDate?: string;
  emails: string[];
  phones: string[];
  amountsAED: number[];
  vatAmountsAED: number[];
  dates: string[];
  ftaDecisionReference?: string;
  penaltyAmountAED?: number;
  uncertainFields: string[];
}

export interface ExtractedDocumentResult {
  fileName: string;
  extension: string;
  extractionMethod: 'csv' | 'xlsx' | 'pdf_text' | 'docx' | 'ocr';
  detectedDocumentType: CompanyDocumentType;
  rawText: string;
  rows: Record<string, unknown>[];
  parsedTransactions: ParsedBankOrLedgerRow[];
  detectedFields: DetectedDocumentFields;
  llmEnriched: boolean;
  confidence: number;
}

const UAE_EMIRATES = [
  'Abu Dhabi',
  'Dubai',
  'Sharjah',
  'Ajman',
  'Umm Al Quwain',
  'Ras Al Khaimah',
  'Fujairah',
] as const;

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

export function classifyDocumentType(fileName: string, rawText: string, rows: Record<string, unknown>[]): CompanyDocumentType {
  const q = `${fileName} ${rawText.slice(0, 2000)}`.toLowerCase();

  if (q.includes('bank statement') || q.includes('opening balance') || q.includes('closing balance') || q.includes('iban')) {
    if (rows.length > 0 || q.includes('debit') || q.includes('credit') || q.includes('statement')) {
      return 'bank_statement';
    }
  }
  if (rows.length > 0 && rows[0] && ('debit' in rows[0] || 'Debit' in rows[0] || 'credit' in rows[0] || 'Credit' in rows[0])) {
    return 'bank_statement';
  }
  if (q.includes('trade license') || q.includes('commercial license') || q.includes('ded license') || q.includes('license no')) {
    return 'trade_license';
  }
  if (q.includes('vat certificate') || q.includes('certificate of registration') || (q.includes('value added tax') && q.includes('trn'))) {
    return 'vat_certificate';
  }
  if (q.includes('corporate tax') && (q.includes('certificate') || q.includes('registration'))) {
    return 'ct_certificate';
  }
  if (q.includes('reconsideration') || q.includes('penalty assessment') || q.includes('fta decision')) {
    return 'fta_notice';
  }
  if (q.includes('tax invoice') || q.includes('invoice no') || q.includes('invoice #')) {
    return 'invoice';
  }
  if (q.includes('profit and loss') || q.includes('balance sheet') || q.includes('trial balance') || q.includes('financial statement')) {
    return 'financial_statement';
  }
  if (q.includes('emirates id') || q.includes('resident identity')) {
    return 'emirates_id';
  }
  if (q.includes('passport')) {
    return 'passport';
  }
  if (q.includes('memorandum of association') || q.includes('moa')) {
    return 'moa';
  }
  return 'other';
}

export function extractStructuredFieldsFromText(text: string): DetectedDocumentFields {
  const companyMatch = text.match(
    /(?:Company\s*Name|Trade\s*Name|Legal\s*Name|Entity\s*Name|Taxpayer\s*Name|Business\s*Name)\s*[:\-]\s*([^\r\n]{3,120})/i
  );
  const trnMatch = text.match(/\b(100\d{12})\b/);
  const ctTrnMatch = text.match(/(?:Corporate\s*Tax\s*TRN|CT\s*TRN)\s*[:\-]?\s*(100\d{12})/i);
  const ibanMatch = text.match(/\b(AE\d{21})\b/i);
  const licenseMatch = text.match(
    /(?:Trade\s*License\s*(?:No|Number|#)?|License\s*(?:No|Number|#)?)\s*[:\-]?\s*([A-Z0-9\-\/]{4,24})/i
  );
  const invoiceMatch = text.match(/(?:Invoice\s*(?:No|Number|#)|Tax\s*Invoice\s*#)\s*[:\-]?\s*([A-Z0-9\-\/]{3,32})/i);
  const addressMatch = text.match(/(?:Address|Registered\s*Address|Location)\s*[:\-]\s*([^\r\n]{5,180})/i);
  const ftaRefMatch = text.match(/(?:Decision\s*(?:Ref|Reference|No)|Assessment\s*(?:Ref|No))\s*[:\-]?\s*([A-Z0-9\-\/]{4,32})/i);
  const penaltyMatch = text.match(/(?:Penalty|Assessed\s*Penalty)\s*(?:Amount)?\s*[:\-]?\s*(?:AED\s*)?([\d,]+(?:\.\d{1,2})?)/i);

  const expiryContextMatch = text.match(
    /(?:Expiry\s*Date|Valid\s*Until|Expires\s*On|Expiration)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i
  );
  const issueContextMatch = text.match(
    /(?:Issue\s*Date|Issued\s*On|Date\s*of\s*Issue)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i
  );
  const regContextMatch = text.match(
    /(?:Registration\s*Date|Effective\s*Date\s*of\s*Registration|Registered\s*On)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i
  );

  const emirate = UAE_EMIRATES.find((em) => new RegExp(`\\b${em}\\b`, 'i').test(text));
  const emails = Array.from(new Set(text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []));
  const phones = Array.from(new Set(text.match(/(?:\+971|00971|0)(?:\s|-)?(?:5\d|2|3|4|6|7|9)(?:\s|-)?\d{3}(?:\s|-)?\d{4}/g) || []));

  const dateMatches = text.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})\b/g) || [];
  const dates = Array.from(
    new Set(dateMatches.map((d) => normalizeDateCandidate(d)).filter((d): d is string => Boolean(d)))
  );

  const vatMatches = text.match(/(?:VAT|Tax\s*Amount)\s*(?:@?\s*5%?)?\s*[:\-]?\s*(?:AED\s*)?([\d,]+(?:\.\d{1,2})?)/gi) || [];
  const vatAmountsAED = vatMatches
    .map((m) => Number(m.replace(/[^0-9.]/g, '')))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 1e10)
    .slice(0, 20);

  const amountMatches = text.match(/(?:AED\s*)?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?/gi) || [];
  const amountsAED = amountMatches
    .map((m) => Number(m.replace(/AED|\s|,/gi, '')))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 1e11)
    .slice(0, 50);

  return {
    companyName: companyMatch?.[1]?.trim(),
    trn: trnMatch?.[1],
    corporateTaxTrn: ctTrnMatch?.[1],
    iban: ibanMatch?.[1]?.toUpperCase(),
    tradeLicenseNumber: licenseMatch?.[1]?.trim(),
    invoiceNumber: invoiceMatch?.[1]?.trim(),
    emirate,
    address: addressMatch?.[1]?.trim(),
    expiryDate: expiryContextMatch ? normalizeDateCandidate(expiryContextMatch[1]) : undefined,
    issueDate: issueContextMatch ? normalizeDateCandidate(issueContextMatch[1]) : undefined,
    registrationDate: regContextMatch ? normalizeDateCandidate(regContextMatch[1]) : undefined,
    emails,
    phones,
    amountsAED,
    vatAmountsAED,
    dates,
    ftaDecisionReference: ftaRefMatch?.[1]?.trim(),
    penaltyAmountAED: penaltyMatch ? Number(penaltyMatch[1].replace(/,/g, '')) : undefined,
    uncertainFields: [],
  };
}

export function extractTransactionsFromRowsOrText(
  rows: Record<string, unknown>[],
  rawText: string
): ParsedBankOrLedgerRow[] {
  const parsed: ParsedBankOrLedgerRow[] = [];

  if (rows.length > 0) {
    for (const row of rows.slice(0, 500)) {
      const debit = Number(String(row.debit ?? row.Debit ?? row.withdrawal ?? 0).replace(/,/g, '')) || 0;
      const credit = Number(String(row.credit ?? row.Credit ?? row.deposit ?? 0).replace(/,/g, '')) || 0;
      const singleAmt = Number(String(row.amountAED ?? row.amount ?? row.Amount ?? row.total ?? 0).replace(/,/g, '')) || 0;
      const rawType = String(row.type ?? row.Type ?? row.direction ?? '').toLowerCase();

      const isCredit =
        credit > 0 || rawType.includes('inc') || rawType.includes('sale') || rawType.includes('cred') || rawType === 'cr';
      const direction: 'debit' | 'credit' = isCredit ? 'credit' : 'debit';
      const type: 'income' | 'expense' = isCredit ? 'income' : 'expense';
      const amountAED = credit > 0 ? credit : debit > 0 ? debit : Math.abs(singleAmt);
      if (!amountAED || !Number.isFinite(amountAED)) continue;

      const d = normalizeDateCandidate(String(row.transactionDate ?? row.date ?? row.Date ?? '')) || new Date().toISOString().slice(0, 10);
      const vatRate = Number(row.vatRate ?? row.VAT ?? 5);
      const vatAmountAED = row.vatAmountAED !== undefined ? Number(row.vatAmountAED) : Number(((amountAED * vatRate) / 100).toFixed(2));

      parsed.push({
        date: d,
        description: String(row.description ?? row.Description ?? row.narration ?? 'Imported transaction'),
        reference: row.reference ? String(row.reference) : undefined,
        direction,
        type,
        amountAED,
        vatRate: Number.isFinite(vatRate) ? vatRate : 5,
        vatAmountAED: Number.isFinite(vatAmountAED) ? vatAmountAED : 0,
        category: row.category ? String(row.category) : isCredit ? 'Revenue' : 'Operating Expense',
      });
    }
    return parsed;
  }

  // Fallback line extraction for PDF/DOCX/OCR statements
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const match = line.match(
      /^(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})\s+(.+?)\s+(DEBIT|CREDIT|DR|CR)?\s*(?:AED\s*)?([\d,]+\.\d{2}|\d[\d,]*)$/i
    );
    if (match) {
      const [, rawDate, desc, dirRaw, amtRaw] = match;
      const amountAED = Number(amtRaw.replace(/,/g, ''));
      const d = normalizeDateCandidate(rawDate);
      if (d && Number.isFinite(amountAED) && amountAED > 0) {
        const isCredit = Boolean(dirRaw && /cr|credit/i.test(dirRaw));
        parsed.push({
          date: d,
          description: desc.trim(),
          direction: isCredit ? 'credit' : 'debit',
          type: isCredit ? 'income' : 'expense',
          amountAED,
          vatRate: 5,
        });
      }
    }
  }
  return parsed;
}

export async function extractDocumentContent(filePath: string, originalName?: string): Promise<ExtractedDocumentResult> {
  const ext = path.extname(originalName || filePath).toLowerCase();
  const fileName = originalName || path.basename(filePath);

  let extractionMethod: ExtractedDocumentResult['extractionMethod'] = 'pdf_text';
  let rawText = '';
  let rows: Record<string, unknown>[] = [];
  let confidence = 0.9;

  if (ext === '.csv') {
    extractionMethod = 'csv';
    rawText = fs.readFileSync(filePath, 'utf8');
    rows = parseCsv(rawText, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
    }) as Record<string, unknown>[];
    confidence = 0.98;
  } else if (ext === '.xlsx' || ext === '.xls') {
    extractionMethod = 'xlsx';
    const workbook = XLSX.readFile(filePath);
    const firstSheet = workbook.SheetNames[0];
    const sheet = workbook.Sheets[firstSheet];
    rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
    rawText = rows.map((r) => Object.entries(r).map(([k, v]) => `${k}: ${v}`).join(' | ')).join('\n');
    confidence = 0.97;
  } else if (ext === '.docx') {
    extractionMethod = 'docx';
    const buffer = fs.readFileSync(filePath);
    const res = await mammoth.extractRawText({ buffer });
    rawText = (res.value || '').trim();
    confidence = rawText.length > 15 ? 0.94 : 0.5;
  } else if (ext === '.pdf') {
    extractionMethod = 'pdf_text';
    const buffer = fs.readFileSync(filePath);
    try {
      // Pass Uint8Array view so pdf-parse's embedded pdf.js works cleanly on modern Node runtimes
      const parsed = await pdfParse(new Uint8Array(buffer));
      rawText = (parsed.text || '').trim();
      confidence = rawText.length > 20 ? 0.9 : 0.45;
    } catch {
      rawText = '';
      confidence = 0.25;
    }
  } else if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    extractionMethod = 'ocr';
    const worker = await createWorker('eng');
    try {
      const result = await worker.recognize(filePath);
      rawText = (result.data.text || '').trim();
      confidence = typeof result.data.confidence === 'number' ? Number((result.data.confidence / 100).toFixed(2)) : 0.75;
    } finally {
      await worker.terminate();
    }
  } else {
    throw new Error(`Unsupported document extension: ${ext}`);
  }

  const detectedDocumentType = classifyDocumentType(fileName, rawText, rows);
  const detectedFields = extractStructuredFieldsFromText(rawText);
  const parsedTransactions = extractTransactionsFromRowsOrText(rows, rawText);

  let llmEnriched = false;
  if (getAIStatus().configured && (rawText.length > 0 || rows.length > 0)) {
    const llmResp = await callConfiguredLLM({
      systemPrompt: `You are a UAE accounting & tax document intelligence extractor.
Extract ONLY facts explicitly present in the document. NEVER invent missing financial or legal values.
Return strict JSON with optional keys:
{
  "documentType": "trade_license|vat_certificate|ct_certificate|bank_statement|invoice|financial_statement|fta_notice|emirates_id|passport|moa|other",
  "companyName": string|null,
  "trn": string|null,
  "tradeLicenseNumber": string|null,
  "emirate": "Abu Dhabi"|"Dubai"|"Sharjah"|"Ajman"|"Umm Al Quwain"|"Ras Al Khaimah"|"Fujairah"|null,
  "address": string|null,
  "email": string|null,
  "phone": string|null,
  "issueDate": "YYYY-MM-DD"|null,
  "expiryDate": "YYYY-MM-DD"|null,
  "registrationDate": "YYYY-MM-DD"|null,
  "invoiceNumber": string|null,
  "iban": string|null,
  "ftaDecisionReference": string|null,
  "penaltyAmountAED": number|null,
  "uncertainFields": string[]
}`,
      userPrompt: JSON.stringify({ fileName, text: rawText.slice(0, 8000), sampleRows: rows.slice(0, 15) }),
      jsonMode: true,
    });

    if (llmResp.executionMode === 'llm' && llmResp.text) {
      try {
        const parsedJson = JSON.parse(llmResp.text) as Record<string, any>;
        llmEnriched = true;
        if (parsedJson.companyName && !detectedFields.companyName) detectedFields.companyName = String(parsedJson.companyName);
        if (parsedJson.trn && !detectedFields.trn) detectedFields.trn = String(parsedJson.trn);
        if (parsedJson.tradeLicenseNumber && !detectedFields.tradeLicenseNumber) {
          detectedFields.tradeLicenseNumber = String(parsedJson.tradeLicenseNumber);
        }
        if (parsedJson.emirate && !detectedFields.emirate) detectedFields.emirate = parsedJson.emirate;
        if (parsedJson.address && !detectedFields.address) detectedFields.address = String(parsedJson.address);
        if (parsedJson.email && detectedFields.emails.length === 0) detectedFields.emails.push(String(parsedJson.email));
        if (parsedJson.phone && detectedFields.phones.length === 0) detectedFields.phones.push(String(parsedJson.phone));
        if (parsedJson.expiryDate && !detectedFields.expiryDate) detectedFields.expiryDate = String(parsedJson.expiryDate);
        if (parsedJson.issueDate && !detectedFields.issueDate) detectedFields.issueDate = String(parsedJson.issueDate);
        if (parsedJson.registrationDate && !detectedFields.registrationDate) {
          detectedFields.registrationDate = String(parsedJson.registrationDate);
        }
        if (parsedJson.invoiceNumber && !detectedFields.invoiceNumber) detectedFields.invoiceNumber = String(parsedJson.invoiceNumber);
        if (parsedJson.iban && !detectedFields.iban) detectedFields.iban = String(parsedJson.iban);
        if (parsedJson.ftaDecisionReference && !detectedFields.ftaDecisionReference) {
          detectedFields.ftaDecisionReference = String(parsedJson.ftaDecisionReference);
        }
        if (typeof parsedJson.penaltyAmountAED === 'number' && !detectedFields.penaltyAmountAED) {
          detectedFields.penaltyAmountAED = parsedJson.penaltyAmountAED;
        }
        if (Array.isArray(parsedJson.uncertainFields)) {
          detectedFields.uncertainFields = parsedJson.uncertainFields.map(String);
        }
      } catch {
        // Keep deterministic extraction if LLM JSON parsing fails
      }
    }
  }

  return {
    fileName,
    extension: ext,
    extractionMethod,
    detectedDocumentType,
    rawText,
    rows,
    parsedTransactions,
    detectedFields,
    llmEnriched,
    confidence,
  };
}
