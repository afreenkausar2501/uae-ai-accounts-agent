import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapInvoice } from '../db/mappers';
import { resolveApprovedTaxRules } from '../services/taxRuleService';
import { generateCode } from '../utils/idGenerator';
import { generateTaxInvoicePdf } from '../services/pdfGenerator';
import { createApprovalRequest } from '../approval/approvalService';
import { recordAudit } from '../services/auditService';

const router = createAsyncRouter();

const invoiceSchema = z.object({
  companyId: z.string().min(1),
  customerId: z.string().optional(),
  issueDate: z.string().min(4),
  dueDate: z.string().min(4),
  customerName: z.string().min(1),
  customerTrn: z.string().optional(),
  customerAddress: z.string().min(1),
  notes: z.string().optional(),
  items: z
    .array(
      z.object({
        description: z.string().min(1),
        quantity: z.coerce.number().positive(),
        unitPriceAED: z.coerce.number().min(0),
        discountAED: z.coerce.number().min(0).default(0),
        vatRate: z.coerce.number().min(0).max(100).default(5),
      })
    )
    .min(1),
});

function computeInvoiceTotals(items: z.infer<typeof invoiceSchema>['items']) {
  let subtotalAED = 0;
  let discountTotalAED = 0;
  let taxableAmountAED = 0;
  let vatTotalAED = 0;

  const computedItems = items.map((item) => {
    const gross = Number((item.quantity * item.unitPriceAED).toFixed(2));
    const discount = Math.min(gross, item.discountAED || 0);
    const taxable = Number((gross - discount).toFixed(2));
    const vat = Number(((taxable * item.vatRate) / 100).toFixed(2));
    const lineTotal = Number((taxable + vat).toFixed(2));

    subtotalAED += gross;
    discountTotalAED += discount;
    taxableAmountAED += taxable;
    vatTotalAED += vat;

    return {
      description: item.description,
      quantity: item.quantity,
      unitPriceAED: item.unitPriceAED,
      discountAED: discount,
      vatRate: item.vatRate,
      taxableAmountAED: taxable,
      vatAmountAED: vat,
      lineTotalAED: lineTotal,
    };
  });

  return {
    items: computedItems,
    subtotalAED: Number(subtotalAED.toFixed(2)),
    discountTotalAED: Number(discountTotalAED.toFixed(2)),
    taxableAmountAED: Number(taxableAmountAED.toFixed(2)),
    vatTotalAED: Number(vatTotalAED.toFixed(2)),
    grandTotalAED: Number((taxableAmountAED + vatTotalAED).toFixed(2)),
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('invoices')
    .select('*, companies(id, name, trn), invoice_items(*)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });

  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    query = query.eq('company_id', req.query.companyId);
  }
  const { data, error } = await query;
  assertNoDbError(error, 'List invoices');
  res.json({ invoices: (data || []).map((inv) => mapInvoice(inv, inv.invoice_items || [])) });
});

router.post('/', validateBody(invoiceSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof invoiceSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company, error: compErr } = await supabase
    .from('companies')
    .select('*')
    .eq('id', data.companyId)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(compErr, 'Lookup supplier company');
  if (!company) throw new AppError('Supplier company not found', 404);

  if (data.customerId) {
    const { data: cust } = await supabase.from('customers').select('id').eq('id', data.customerId).is('deleted_at', null).maybeSingle();
    if (!cust) throw new AppError('Customer not found', 404);
  }

  const rules = await resolveApprovedTaxRules({ asOfDate: data.issueDate.slice(0, 10) });
  const totals = computeInvoiceTotals(data.items);
  const invoiceNumber = generateCode('INV');
  const history = [{ status: 'draft', changedBy: req.admin!.email, changedAt: new Date().toISOString(), note: `Draft invoice created (${rules.version})` }];

  const { data: invRow, error: invErr } = await supabase
    .from('invoices')
    .insert({
      company_id: company.id,
      customer_id: data.customerId || null,
      invoice_number: invoiceNumber,
      issue_date: data.issueDate.slice(0, 10),
      due_date: data.dueDate.slice(0, 10),
      supplier_name: company.name,
      supplier_trn: company.trn || null,
      supplier_address: company.address,
      customer_name: data.customerName,
      customer_trn: data.customerTrn || null,
      customer_address: data.customerAddress,
      subtotal_aed: totals.subtotalAED,
      discount_total_aed: totals.discountTotalAED,
      taxable_amount_aed: totals.taxableAmountAED,
      vat_total_aed: totals.vatTotalAED,
      grand_total_aed: totals.grandTotalAED,
      rule_version: rules.version,
      status: 'draft',
      notes: data.notes || null,
      history,
    })
    .select('*')
    .single();
  assertNoDbError(invErr, 'Insert invoice');

  const { data: itemRows, error: itemErr } = await supabase
    .from('invoice_items')
    .insert(
      totals.items.map((item, idx) => ({
        invoice_id: invRow.id,
        line_order: idx + 1,
        description: item.description,
        quantity: item.quantity,
        unit_price_aed: item.unitPriceAED,
        discount_aed: item.discountAED,
        vat_rate: item.vatRate,
        taxable_amount_aed: item.taxableAmountAED,
        vat_amount_aed: item.vatAmountAED,
        line_total_aed: item.lineTotalAED,
      }))
    )
    .select('*');
  assertNoDbError(itemErr, 'Insert invoice items');

  const mapped = mapInvoice(invRow, itemRows || []);
  const pdfDoc = await generateTaxInvoicePdf(mapped);

  const { data: finalInv } = await supabase
    .from('invoices')
    .update({ pdf_document_id: pdfDoc.id })
    .eq('id', invRow.id)
    .select('*')
    .single();

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: company.id,
    module: 'invoice-creation',
    action: 'CREATE_INVOICE',
    entityType: 'Invoice',
    entityId: invRow.id,
    details: { invoiceNumber, grandTotalAED: totals.grandTotalAED },
    ipAddress: req.ip,
  });

  res.status(201).json({ invoice: mapInvoice(finalInv || invRow, itemRows || []), pdfDocumentId: pdfDoc.id });
});

router.post('/:id/request-approval', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: existing, error: fetchErr } = await supabase
    .from('invoices')
    .select('*, invoice_items(*)')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(fetchErr, 'Fetch invoice');
  if (!existing) throw new AppError('Invoice not found', 404);

  const history = Array.isArray(existing.history) ? [...existing.history] : [];
  history.push({ status: 'pending_approval', changedBy: req.admin!.email, changedAt: new Date().toISOString(), note: 'Submitted for approval' });

  const { data: updated, error: updErr } = await supabase
    .from('invoices')
    .update({ status: 'pending_approval', history })
    .eq('id', existing.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Update invoice pending approval');

  const approval = await createApprovalRequest({
    companyId: existing.company_id,
    module: 'invoice-creation',
    entityType: 'Invoice',
    entityId: existing.id,
    actionType: 'APPROVE_TAX_INVOICE',
    title: `Tax Invoice ${existing.invoice_number}`,
    summary: `Customer: ${existing.customer_name} | Total: ${Number(existing.grand_total_aed).toFixed(2)} AED (VAT ${Number(existing.vat_total_aed).toFixed(2)} AED)`,
    requestedBy: req.admin!.email,
  });

  res.json({ invoice: mapInvoice(updated, existing.invoice_items || []), approval });
});

router.post('/:id/issue', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: existing, error: fetchErr } = await supabase
    .from('invoices')
    .select('*, invoice_items(*)')
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .maybeSingle();
  assertNoDbError(fetchErr, 'Fetch invoice');
  if (!existing) throw new AppError('Invoice not found', 404);
  if (existing.status !== 'approved') {
    throw new AppError('Invoice must be approved by Admin before it can be issued.', 400);
  }

  const nowIso = new Date().toISOString();
  const history = Array.isArray(existing.history) ? [...existing.history] : [];
  history.push({ status: 'issued', changedBy: req.admin!.email, changedAt: nowIso, note: 'Issued officially' });

  const { data: updated, error: updErr } = await supabase
    .from('invoices')
    .update({ status: 'issued', issued_at: nowIso, history })
    .eq('id', existing.id)
    .select('*')
    .single();
  assertNoDbError(updErr, 'Issue invoice');

  const mapped = mapInvoice(updated, existing.invoice_items || []);
  const pdfDoc = await generateTaxInvoicePdf(mapped);
  await supabase.from('invoices').update({ pdf_document_id: pdfDoc.id }).eq('id', existing.id);

  await recordAudit({
    actorId: req.admin!.id,
    actorEmail: req.admin!.email,
    companyId: existing.company_id,
    module: 'invoice-creation',
    action: 'ISSUE_INVOICE',
    entityType: 'Invoice',
    entityId: existing.id,
    ipAddress: req.ip,
  });

  res.json({ invoice: { ...mapped, pdfDocumentId: pdfDoc.id }, pdfDocumentId: pdfDoc.id });
});

export default router;
