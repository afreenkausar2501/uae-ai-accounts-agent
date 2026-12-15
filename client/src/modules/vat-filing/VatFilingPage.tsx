import React, { useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const VatFilingPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [reviews, setReviews] = useState<Array<{ _id: string; reviewNumber: string; taxPeriod: string; status: string; discrepancies: Array<{ field: string; difference: number; description: string }>; potentialErrors: string[]; missingInvoiceReferences: string[]; returnData: { declaredNetVatAED: number }; accountingComputed: { netVatAED: number }; reportDocumentId?: string }>>([]);
  const [form, setForm] = useState({
    taxPeriod: '2026-Q1',
    periodStart: '2026-01-01',
    periodEnd: '2026-03-31',
    standardRatedSalesAED: '100000',
    declaredOutputVatAED: '5000',
    standardRatedPurchasesAED: '40000',
    declaredInputVatAED: '2000',
  });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/vat-filing', { params: companyId ? { companyId } : undefined });
    setReviews(res.data.reviews);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const submitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId) return setError('Select a company.');
    setError('');
    try {
      await api.post('/modules/vat-filing', {
        companyId,
        taxPeriod: form.taxPeriod,
        periodStart: form.periodStart,
        periodEnd: form.periodEnd,
        standardRatedSalesAED: Number(form.standardRatedSalesAED),
        declaredOutputVatAED: Number(form.declaredOutputVatAED),
        standardRatedPurchasesAED: Number(form.standardRatedPurchasesAED),
        declaredInputVatAED: Number(form.declaredInputVatAED),
      });
      setSuccess('VAT Filing review completed and discrepancies analyzed.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const requestApproval = async (id: string) => {
    await api.post(`/modules/vat-filing/${id}/request-approval`);
    setSuccess('VAT filing review submitted for Admin approval.');
    await load();
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={7}
        title="Checking VAT Filing Company"
        description="Compare declared VAT return figures against accounting ledgers, highlight missing invoices, validate 5% VAT math, and require Admin approval."
      />
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Run VAT Return Check">
          <form onSubmit={submitReview} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <input required placeholder="Tax Period (e.g., 2026-Q1)" value={form.taxPeriod} onChange={(e) => setForm({ ...form, taxPeriod: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <input type="date" value={form.periodStart} onChange={(e) => setForm({ ...form, periodStart: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="date" value={form.periodEnd} onChange={(e) => setForm({ ...form, periodEnd: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <input type="number" step="0.01" placeholder="Standard Sales AED" value={form.standardRatedSalesAED} onChange={(e) => setForm({ ...form, standardRatedSalesAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Declared Output VAT AED" value={form.declaredOutputVatAED} onChange={(e) => setForm({ ...form, declaredOutputVatAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Standard Purchases AED" value={form.standardRatedPurchasesAED} onChange={(e) => setForm({ ...form, standardRatedPurchasesAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Declared Input VAT AED" value={form.declaredInputVatAED} onChange={(e) => setForm({ ...form, declaredInputVatAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold">Check VAT Return & Generate Report</button>
          </form>
        </Card>

        <Card title="VAT Filing Reviews" className="lg:col-span-2">
          <div className="space-y-3">
            {reviews.map((r) => (
              <div key={r._id} className="p-3.5 rounded-lg border border-slate-200 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-navy-900">{r.reviewNumber}</span> • {r.taxPeriod} • Declared Net: {r.returnData.declaredNetVatAED.toFixed(2)} AED vs Ledger: {r.accountingComputed.netVatAED.toFixed(2)} AED
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={r.status} />
                    <PdfButton documentId={r.reportDocumentId} label="PDF Report" />
                    {r.status === 'draft' && (
                      <button onClick={() => requestApproval(r._id)} className="px-2.5 py-1 rounded bg-navy-900 text-white">Request Approval</button>
                    )}
                  </div>
                </div>
                {r.discrepancies.length > 0 && (
                  <div className="bg-rose-50 text-rose-800 p-2 rounded">
                    {r.discrepancies.map((d, i) => <div key={i}>• {d.field}: diff {d.difference} AED — {d.description}</div>)}
                  </div>
                )}
                {r.potentialErrors.length > 0 && (
                  <div className="bg-amber-50 text-amber-800 p-2 rounded">
                    {r.potentialErrors.map((e, i) => <div key={i}>• {e}</div>)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
};
