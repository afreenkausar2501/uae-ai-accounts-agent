import React, { useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const CtFilingPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [reviews, setReviews] = useState<Array<{ _id: string; reviewNumber: string; taxPeriod: string; accountingProfitAED: number; adjustedTaxableIncomeAED: number; corporateTaxPayableAED: number; smallBusinessReliefApplied: boolean; missingDocuments: string[]; status: string; reportDocumentId?: string }>>([]);
  const [form, setForm] = useState({
    taxPeriod: 'FY-2025',
    periodStart: '2025-01-01',
    periodEnd: '2025-12-31',
    totalIncomeAED: '',
    totalExpensesAED: '',
    nonDeductibleExpensesAED: '0',
    entertainmentExpensesAED: '0',
    exemptIncomeAED: '0',
    electSmallBusinessRelief: false,
  });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/ct-filing', { params: companyId ? { companyId } : undefined });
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
      await api.post('/modules/ct-filing', {
        companyId,
        taxPeriod: form.taxPeriod,
        periodStart: form.periodStart,
        periodEnd: form.periodEnd,
        ...(form.totalIncomeAED !== '' ? { totalIncomeAED: Number(form.totalIncomeAED) } : {}),
        ...(form.totalExpensesAED !== '' ? { totalExpensesAED: Number(form.totalExpensesAED) } : {}),
        nonDeductibleExpensesAED: Number(form.nonDeductibleExpensesAED),
        entertainmentExpensesAED: Number(form.entertainmentExpensesAED),
        exemptIncomeAED: Number(form.exemptIncomeAED),
        electSmallBusinessRelief: form.electSmallBusinessRelief,
      });
      setSuccess('UAE Corporate Tax review completed (0% up to AED 375,000, 9% above).');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const requestApproval = async (id: string) => {
    await api.post(`/modules/ct-filing/${id}/request-approval`);
    setSuccess('CT filing review submitted for Admin approval.');
    await load();
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={8}
        title="Checking CT Filing Company"
        description="Analyze UAE Corporate Tax profit, entertainment 50% disallowance, non-deductible expenses, Small Business Relief, and 9% CT payable."
      />
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Analyze Corporate Tax Period">
          <form onSubmit={submitReview} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <input required placeholder="Tax Period (e.g., FY-2025)" value={form.taxPeriod} onChange={(e) => setForm({ ...form, taxPeriod: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <input type="date" value={form.periodStart} onChange={(e) => setForm({ ...form, periodStart: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="date" value={form.periodEnd} onChange={(e) => setForm({ ...form, periodEnd: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <input type="number" step="0.01" placeholder="Total Income AED (blank = auto from ledger)" value={form.totalIncomeAED} onChange={(e) => setForm({ ...form, totalIncomeAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Total Expenses AED (blank = auto from ledger)" value={form.totalExpensesAED} onChange={(e) => setForm({ ...form, totalExpensesAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Non-Deductible Add-backs AED" value={form.nonDeductibleExpensesAED} onChange={(e) => setForm({ ...form, nonDeductibleExpensesAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Entertainment Expenses AED (50% disallowed)" value={form.entertainmentExpensesAED} onChange={(e) => setForm({ ...form, entertainmentExpensesAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.electSmallBusinessRelief} onChange={(e) => setForm({ ...form, electSmallBusinessRelief: e.target.checked })} />
              Elect Small Business Relief (Revenue &lt;= 3M AED)
            </label>
            <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold">Calculate CT & Generate Report</button>
          </form>
        </Card>

        <Card title="Corporate Tax Reviews" className="lg:col-span-2">
          <div className="space-y-3">
            {reviews.map((r) => (
              <div key={r._id} className="p-3.5 rounded-lg border border-slate-200 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-navy-900">{r.reviewNumber}</span> • {r.taxPeriod} • Profit: {r.accountingProfitAED.toLocaleString()} AED •{' '}
                    <strong>CT Payable: {r.corporateTaxPayableAED.toLocaleString()} AED</strong>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={r.status} />
                    <PdfButton documentId={r.reportDocumentId} label="PDF Report" />
                    {r.status === 'draft' && (
                      <button onClick={() => requestApproval(r._id)} className="px-2.5 py-1 rounded bg-navy-900 text-white">Request Approval</button>
                    )}
                  </div>
                </div>
                {r.missingDocuments.length > 0 && (
                  <div className="bg-amber-50 text-amber-800 p-2 rounded">Missing Documents: {r.missingDocuments.join(', ')}</div>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
};
