import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { PDFDocument as PDFLibDocument, rgb } from 'pdf-lib';
import { env } from '../config/env';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapGeneratedDocument } from '../db/mappers';
import { ensureStorageDirectories } from '../middleware/upload';
import { readStoredFileBuffer, storeFileReference } from './storageService';
import { GeneratedDocumentCategory, IInvoice } from '../types/models';

function buildSafePdfName(prefix: string): { fileName: string; filePath: string } {
  ensureStorageDirectories();
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${safePrefix}_${Date.now()}.pdf`;
  return {
    fileName,
    filePath: path.join(env.generatedDir, fileName),
  };
}

async function getNextDocumentVersion(
  sourceEntityType: string,
  sourceEntityId: string,
  documentCategory: GeneratedDocumentCategory
): Promise<number> {
  const supabase = getSupabaseAdmin();
  const { count, error } = await supabase
    .from('generated_documents')
    .select('id', { count: 'exact', head: true })
    .eq('source_entity_type', sourceEntityType)
    .eq('source_entity_id', sourceEntityId)
    .eq('document_category', documentCategory)
    .is('deleted_at', null);

  assertNoDbError(error, 'Count generated document versions');
  return (count || 0) + 1;
}

export async function generateStructuredPdfDocument(params: {
  companyId: string;
  module: string;
  sourceEntityType: string;
  sourceEntityId: string;
  documentCategory: GeneratedDocumentCategory;
  title: string;
  subtitle?: string;
  metadataRows: Array<{ label: string; value: string }>;
  sections: Array<{ heading: string; body: string }>;
  footerNotice?: string;
  approvedBy?: string;
  approvedAt?: Date | string;
  templateName?: string;
}) {
  const { fileName, filePath } = buildSafePdfName(`${params.module}_${params.documentCategory}`);

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);

    doc.rect(0, 0, doc.page.width, 78).fill('#102a43');
    doc.fillColor('#ffffff').fontSize(18).font('Helvetica-Bold').text(params.title, 48, 24);
    if (params.subtitle) {
      doc.fillColor('#99f6e4').fontSize(10).font('Helvetica').text(params.subtitle, 48, 48);
    }

    doc.fillColor('#1e293b').moveDown(3);
    let y = 98;

    doc
      .roundedRect(48, y, doc.page.width - 96, Math.max(44, params.metadataRows.length * 18 + 18), 6)
      .fill('#f8fafc')
      .stroke('#cbd5e1');
    y += 12;
    for (const row of params.metadataRows) {
      doc.fillColor('#475569').font('Helvetica-Bold').fontSize(9.5).text(`${row.label}:`, 62, y, { width: 150 });
      doc.fillColor('#0f172a').font('Helvetica').fontSize(9.5).text(row.value || '-', 215, y, { width: 320 });
      y += 18;
    }

    y += 18;
    doc.y = y;

    for (const sec of params.sections) {
      doc.fillColor('#0f766e').font('Helvetica-Bold').fontSize(12).text(sec.heading);
      doc.moveDown(0.35);
      doc.fillColor('#1e293b').font('Helvetica').fontSize(10).text(sec.body, {
        lineGap: 3,
        align: 'left',
      });
      doc.moveDown(1);
    }

    const footerY = doc.page.height - 54;
    doc.moveTo(48, footerY - 8).lineTo(doc.page.width - 48, footerY - 8).stroke('#cbd5e1');
    doc
      .fillColor('#64748b')
      .fontSize(8.5)
      .text(
        params.footerNotice ||
          'UAE AI Accounts Department Agent | Generated for compliance review. Official external submissions require explicit administrator approval.',
        48,
        footerY,
        { width: doc.page.width - 96, align: 'center' }
      );

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });

  const stats = fs.statSync(filePath);
  const stored = await storeFileReference(filePath, fileName, stats.size, {
    kind: 'generated',
    companyId: params.companyId,
    contentType: 'application/pdf',
  });

  const version = await getNextDocumentVersion(params.sourceEntityType, params.sourceEntityId, params.documentCategory);
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('generated_documents')
    .insert({
      company_id: params.companyId,
      module: params.module,
      source_entity_type: params.sourceEntityType,
      source_entity_id: params.sourceEntityId,
      document_category: params.documentCategory,
      title: params.title,
      file_name: stored.fileName,
      file_path: stored.filePath,
      storage_bucket: stored.bucket || null,
      version,
      approved_by: params.approvedBy || null,
      approved_at: params.approvedAt ? new Date(params.approvedAt).toISOString() : null,
      template_name: params.templateName || 'uae-standard-a4',
    })
    .select('*')
    .single();

  assertNoDbError(error, 'Insert generated PDF metadata');
  return mapGeneratedDocument(data);
}

export async function generateTaxInvoicePdf(invoice: IInvoice) {
  const { fileName, filePath } = buildSafePdfName(`TAX_INVOICE_${invoice.invoiceNumber}`);

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 45, size: 'A4' });
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);

    doc.rect(0, 0, doc.page.width, 84).fill('#102a43');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(20).text('TAX INVOICE', 45, 22);
    doc
      .fillColor('#99f6e4')
      .font('Helvetica')
      .fontSize(10)
      .text(`Invoice #: ${invoice.invoiceNumber}  |  Status: ${invoice.status.toUpperCase()}`, 45, 50);

    let y = 104;
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10).text('SUPPLIER (FROM)', 45, y);
    doc.text('BILL TO (CUSTOMER)', 310, y);

    y += 16;
    doc.font('Helvetica').fontSize(9.5).fillColor('#334155');
    doc.text(invoice.supplierName, 45, y, { width: 240 });
    doc.text(`TRN: ${invoice.supplierTrn || 'Pending / Not Provided'}`, 45, y + 14);
    doc.text(invoice.supplierAddress, 45, y + 28, { width: 240 });

    doc.text(invoice.customerName, 310, y, { width: 240 });
    doc.text(`TRN: ${invoice.customerTrn || 'N/A'}`, 310, y + 14);
    doc.text(invoice.customerAddress, 310, y + 28, { width: 240 });

    y += 74;
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9.5);
    doc.text(`Issue Date: ${new Date(invoice.issueDate).toISOString().slice(0, 10)}`, 45, y);
    doc.text(`Due Date: ${new Date(invoice.dueDate).toISOString().slice(0, 10)}`, 210, y);
    doc.text(`Rule Version: ${invoice.ruleVersion}`, 380, y);

    y += 24;
    doc.rect(45, y, 505, 22).fill('#0f766e');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.5);
    doc.text('Description', 52, y + 7, { width: 175 });
    doc.text('Qty', 230, y + 7, { width: 35, align: 'right' });
    doc.text('Unit (AED)', 270, y + 7, { width: 65, align: 'right' });
    doc.text('Disc', 340, y + 7, { width: 45, align: 'right' });
    doc.text('VAT %', 390, y + 7, { width: 40, align: 'right' });
    doc.text('VAT (AED)', 435, y + 7, { width: 52, align: 'right' });
    doc.text('Total', 492, y + 7, { width: 52, align: 'right' });

    y += 26;
    doc.font('Helvetica').fontSize(8.5).fillColor('#1e293b');
    for (const item of invoice.items) {
      doc.text(item.description, 52, y, { width: 175 });
      doc.text(Number(item.quantity).toFixed(2), 230, y, { width: 35, align: 'right' });
      doc.text(Number(item.unitPriceAED).toFixed(2), 270, y, { width: 65, align: 'right' });
      doc.text(Number(item.discountAED).toFixed(2), 340, y, { width: 45, align: 'right' });
      doc.text(`${item.vatRate}%`, 390, y, { width: 40, align: 'right' });
      doc.text(Number(item.vatAmountAED).toFixed(2), 435, y, { width: 52, align: 'right' });
      doc.text(Number(item.lineTotalAED).toFixed(2), 492, y, { width: 52, align: 'right' });
      y += 20;
    }

    y += 14;
    doc.moveTo(330, y).lineTo(550, y).stroke('#cbd5e1');
    y += 10;

    const totals = [
      ['Subtotal:', `${Number(invoice.subtotalAED).toFixed(2)} AED`],
      ['Discount Total:', `${Number(invoice.discountTotalAED).toFixed(2)} AED`],
      ['Taxable Amount:', `${Number(invoice.taxableAmountAED).toFixed(2)} AED`],
      ['Total VAT:', `${Number(invoice.vatTotalAED).toFixed(2)} AED`],
    ];
    for (const [label, val] of totals) {
      doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(label, 340, y, { width: 105 });
      doc.font('Helvetica-Bold').fillColor('#0f172a').text(val, 445, y, { width: 100, align: 'right' });
      y += 16;
    }

    doc.rect(335, y + 4, 215, 24).fill('#102a43');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(10.5).text('GRAND TOTAL:', 345, y + 10);
    doc.text(`${Number(invoice.grandTotalAED).toFixed(2)} AED`, 445, y + 10, { width: 98, align: 'right' });

    if (invoice.status === 'draft' || invoice.status === 'pending_approval') {
      doc
        .fillColor('#dc2626')
        .font('Helvetica-Bold')
        .fontSize(10)
        .text('DRAFT / UNAPPROVED — NOT FOR OFFICIAL ISSUE UNTIL ADMIN APPROVAL', 45, y + 45);
    }

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });

  const stats = fs.statSync(filePath);
  const stored = await storeFileReference(filePath, fileName, stats.size, {
    kind: 'generated',
    companyId: invoice.companyId,
    contentType: 'application/pdf',
  });

  const version = await getNextDocumentVersion('Invoice', invoice.id, 'invoice_pdf');
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('generated_documents')
    .insert({
      company_id: invoice.companyId,
      module: 'invoice-creation',
      source_entity_type: 'Invoice',
      source_entity_id: invoice.id,
      document_category: 'invoice_pdf',
      title: `Tax Invoice ${invoice.invoiceNumber}`,
      file_name: stored.fileName,
      file_path: stored.filePath,
      storage_bucket: stored.bucket || null,
      version,
      approved_by: invoice.approvedBy || null,
      approved_at: invoice.approvedAt ? new Date(invoice.approvedAt).toISOString() : null,
    })
    .select('*')
    .single();

  assertNoDbError(error, 'Insert tax invoice PDF metadata');
  return mapGeneratedDocument(data);
}

export async function applyStampAndSignatureToPdf(params: {
  companyId: string;
  sourcePdfPath: string;
  sourceStorageBucket?: string;
  sourceEntityType: string;
  sourceEntityId: string;
  stampFile?: { filePath: string; storageBucket?: string; id: string; fileName: string };
  signatureFile?: { filePath: string; storageBucket?: string; id: string; fileName: string };
  stampPos?: { x: number; y: number; width: number; height: number; page?: number };
  signaturePos?: { x: number; y: number; width: number; height: number; page?: number };
  approverName: string;
  approverId: string;
  title: string;
  templateName?: string;
}) {
  const existingBytes = await readStoredFileBuffer({
    filePath: params.sourcePdfPath,
    storageBucket: params.sourceStorageBucket,
  });
  const pdfDoc = await PDFLibDocument.load(existingBytes);
  const pages = pdfDoc.getPages();

  const embedImage = async (img: { filePath: string; storageBucket?: string; fileName: string }) => {
    const bytes = await readStoredFileBuffer({
      filePath: img.filePath,
      storageBucket: img.storageBucket,
    });
    const ext = path.extname(img.fileName || img.filePath).toLowerCase();
    return ext === '.png' ? pdfDoc.embedPng(bytes) : pdfDoc.embedJpg(bytes);
  };

  if (params.stampFile) {
    const stampImg = await embedImage(params.stampFile);
    const pageIdx = Math.min(Math.max(0, (params.stampPos?.page || 1) - 1), pages.length - 1);
    const page = pages[pageIdx];
    page.drawImage(stampImg, {
      x: params.stampPos?.x ?? 380,
      y: params.stampPos?.y ?? 90,
      width: params.stampPos?.width ?? 110,
      height: params.stampPos?.height ?? 110,
    });
  }

  if (params.signatureFile) {
    const sigImg = await embedImage(params.signatureFile);
    const pageIdx = Math.min(Math.max(0, (params.signaturePos?.page || 1) - 1), pages.length - 1);
    const page = pages[pageIdx];
    page.drawImage(sigImg, {
      x: params.signaturePos?.x ?? 70,
      y: params.signaturePos?.y ?? 95,
      width: params.signaturePos?.width ?? 140,
      height: params.signaturePos?.height ?? 55,
    });
  }

  const lastPage = pages[pages.length - 1];
  const approvedDate = new Date().toISOString();
  lastPage.drawText(`Authorized & Approved by ${params.approverName} on ${approvedDate}`, {
    x: 45,
    y: 30,
    size: 8,
    color: rgb(0.06, 0.46, 0.43),
  });

  const { fileName, filePath } = buildSafePdfName('STAMPED_SIGNED');
  const outBytes = await pdfDoc.save();
  fs.writeFileSync(filePath, outBytes);

  const stored = await storeFileReference(filePath, fileName, outBytes.length, {
    kind: 'generated',
    companyId: params.companyId,
    contentType: 'application/pdf',
  });

  const version = await getNextDocumentVersion(params.sourceEntityType, params.sourceEntityId, 'stamped_signed_pdf');
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('generated_documents')
    .insert({
      company_id: params.companyId,
      module: 'stamp-sign',
      source_entity_type: params.sourceEntityType,
      source_entity_id: params.sourceEntityId,
      document_category: 'stamped_signed_pdf',
      title: params.title,
      file_name: stored.fileName,
      file_path: stored.filePath,
      storage_bucket: stored.bucket || null,
      version,
      is_stamped: Boolean(params.stampFile),
      is_signed: Boolean(params.signatureFile),
      stamp_id: params.stampFile?.id || null,
      signature_id: params.signatureFile?.id || null,
      approved_by: params.approverId,
      approved_at: new Date().toISOString(),
      template_name: params.templateName || 'official-stamp-sign',
    })
    .select('*')
    .single();

  assertNoDbError(error, 'Insert stamped/signed PDF metadata');
  return mapGeneratedDocument(data);
}
