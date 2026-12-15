import React, { useEffect, useState } from 'react';
import { Plus, Send, CheckCircle2 } from 'lucide-react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const InvoiceCreationPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [invoices, setInvoices] = useState<Array<{ _id: string; invoiceNumber: string; customerName: string; taxableAmountAED: number; vatTotalAED: number; grandTotalAED: number; status: string; pdfDocumentId?: string }>>([]);
  const [form, setForm] = useState({
    customerName: '',
    customerTrn: '',
    customerAddress: '',
    issueDate: new Date().toISOString().slice(0, 10),
    dueDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
    description: 'Accounting & Tax Consultancy Services',
    quantity: '1',
    unitPriceAED: '5000',
    discountAED: '0',
    vatRate: '5',
  });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const res = await api.get('/modules/invoice-creation', { params: companyId ? { companyId } : undefined });
    setInvoices(res.data.invoices);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const gross = Number(form.quantity || 0) * Number(form.unitPriceAED || 0);
  const taxable = Math.max(0, gross - Number(form.discountAED || 0));
  const vatAmt = (taxable * Number(form.vatRate || 0)) / 100;
  const total = taxable + vatAmt;

  const createInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId) return setError('Select a supplier company.');
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      const res = await api.post('/modules/invoice-creation', {
        companyId,
        issueDate: form.issueDate,
        dueDate: form.dueDate,
        customerName: form.customerName,
        customerTrn: form.customerTrn,
        customerAddress: form.customerAddress,
        items: [
          {
            description: form.description,
            quantity: Number(form.quantity),
            unitPriceAED: Number(form.unitPriceAED),
            discountAED: Number(form.discountAED),
            vatRate: Number(form.vatRate),
          },
        ],
      });
      setSuccess(`Tax Invoice ${res.data.invoice.invoiceNumber} created as draft.`);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const requestApproval = async (id: string) => {
    try {
      await api.post(`/modules/invoice-creation/${id}/request-approval`);
      setSuccess('Invoice submitted for Admin approval.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const issueInvoice = async (id: string) => {
    try {
      await api.post(`/modules/invoice-creation/${id}/issue`);
      setSuccess('Approved invoice officially issued and PDF updated.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={4}
        title="UAE Tax Invoice Creation"
        description="Generate compliant UAE Tax Invoices with automatic numbering, 5% VAT calculation, discounts, PDF export, and approval gating."
        right={
          <div className="w-72">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} includeAllOption />
          </div>
        }
      />

      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="New Tax Invoice" className="lg:col-span-1">
          <form onSubmit={createInvoice} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <input required placeholder="Customer Name *" value={form.customerName} onChange={(e) => setForm({ ...form, customerName: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input placeholder="Customer TRN (15 digits)" value={form.customerTrn} onChange={(e) => setForm({ ...form, customerTrn: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input required placeholder="Customer Address *" value={form.customerAddress} onChange={(e) => setForm({ ...form, customerAddress: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <input type="date" value={form.issueDate} onChange={(e) => setForm({ ...form, issueDate: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <input required placeholder="Product / Service Description *" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <input required type="number" step="0.01" placeholder="Qty" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input required type="number" step="0.01" placeholder="Unit Price AED" value={form.unitPriceAED} onChange={(e) => setForm({ ...form, unitPriceAED: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input type="number" step="0.01" placeholder="Discount AED" value={form.discountAED} onChange={(e) => setForm({ ...form, discountAED: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="number" step="0.1" placeholder="VAT %" value={form.vatRate} onChange={(e) => setForm({ ...form, vatRate: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="flex justify-between"><span>Taxable:</span><strong>{taxable.toFixed(2)} AED</strong></div>
              <div className="flex justify-between"><span>VAT ({form.vatRate}%):</span><strong>{vatAmt.toFixed(2)} AED</strong></div>
              <div className="flex justify-between text-navy-900"><span>Grand Total:</span><strong>{total.toFixed(2)} AED</strong></div>
            </div>
            <button disabled={busy} className="w-full py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold flex items-center justify-center gap-1.5">
              <Plus className="w-3.5 h-3.5" /> Create Draft Invoice & PDF
            </button>
          </form>
        </Card>

        <Card title={`Invoice History (${invoices.length})`} className="lg:col-span-2">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3">Invoice #</th>
                  <th className="py-2 px-3">Customer</th>
                  <th className="py-2 px-3 text-right">Taxable</th>
                  <th className="py-2 px-3 text-right">VAT</th>
                  <th className="py-2 px-3 text-right">Total (AED)</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map((inv) => (
                  <tr key={inv._id}>
                    <td className="py-2.5 px-3 font-semibold text-navy-900">{inv.invoiceNumber}</td>
                    <td className="py-2.5 px-3">{inv.customerName}</td>
                    <td className="py-2.5 px-3 text-right">{inv.taxableAmountAED.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-right">{inv.vatTotalAED.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-right font-bold">{inv.grandTotalAED.toFixed(2)}</td>
                    <td className="py-2.5 px-3"><StatusBadge status={inv.status} /></td>
                    <td className="py-2.5 px-3 flex flex-wrap gap-1.5">
                      <PdfButton documentId={inv.pdfDocumentId} label="PDF" />
                      {inv.status === 'draft' && (
                        <button onClick={() => requestApproval(inv._id)} className="inline-flex items-center gap-1 px-2 py-1 rounded bg-navy-900 text-white">
                          <Send className="w-3 h-3" /> Approve Req
                        </button>
                      )}
                      {inv.status === 'approved' && (
                        <button onClick={() => issueInvoice(inv._id)} className="inline-flex items-center gap-1 px-2 py-1 rounded bg-teal-600 text-white">
                          <CheckCircle2 className="w-3 h-3" /> Issue
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </div>
  );
};
