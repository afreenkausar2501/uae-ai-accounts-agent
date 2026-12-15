import React, { useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const VatDeclarationPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [declarations, setDeclarations] = useState<
    Array<{
      _id: string;
      declarationNumber: string;
      taxPeriod: string;
      trailing12MonthsTaxableTurnoverAED: number;
      eligibilityResult: string;
      ruleVersion: string;
      status: string;
      pdfDocumentId?: string;
      aiReviewSummary?: string;
      declarationContent?: string;
      documentChecklist?: Array<{ documentType: string; required: boolean; provided: boolean }>;
    }>
  >([]);
  const [editingId, setEditingId] = useState('');
  const [editText, setEditText] = useState('');
  const [form, setForm] = useState({
    taxPeriod: '2026-Q1',
    trailing12MonthsTaxableTurnoverAED: '',
    expectedNext30DaysTaxableTurnoverAED: '0',
    exemptSuppliesAED: '0',
  });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/vat-declaration', { params: companyId ? { companyId } : undefined });
    setDeclarations(res.data.declarations);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId) return setError('Select a company first.');
    setError('');
    try {
      await api.post('/modules/vat-declaration', {
        companyId,
        taxPeriod: form.taxPeriod,
        ...(form.trailing12MonthsTaxableTurnoverAED !== '' ? { trailing12MonthsTaxableTurnoverAED: Number(form.trailing12MonthsTaxableTurnoverAED) } : {}),
        expectedNext30DaysTaxableTurnoverAED: Number(form.expectedNext30DaysTaxableTurnoverAED),
        exemptSuppliesAED: Number(form.exemptSuppliesAED),
      });
      setSuccess('VAT Registration Declaration & eligibility check generated.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const requestApproval = async (id: string) => {
    await api.post(`/modules/vat-declaration/${id}/request-approval`);
    setSuccess('Declaration submitted for Admin approval.');
    await load();
  };

  const finalize = async (id: string) => {
    try {
      await api.post(`/modules/vat-declaration/${id}/finalize`);
      setSuccess('Declaration finalized.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const saveEdit = async (id: string) => {
    setError('');
    try {
      await api.put(`/modules/vat-declaration/${id}`, { declarationContent: editText });
      setEditingId('');
      setSuccess('Declaration updated and PDF regenerated.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={5}
        title="VAT Registration Declaration"
        description="Calculate taxable turnover, verify UAE VAT thresholds (AED 375,000 mandatory / AED 187,500 voluntary), and generate approved PDF declarations."
      />
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Prepare VAT Declaration">
          <form onSubmit={handleSubmit} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <input required placeholder="Tax Period (e.g., 2026-Q1)" value={form.taxPeriod} onChange={(e) => setForm({ ...form, taxPeriod: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="12M Taxable Turnover AED (blank = auto from ledger)" value={form.trailing12MonthsTaxableTurnoverAED} onChange={(e) => setForm({ ...form, trailing12MonthsTaxableTurnoverAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Expected Next 30 Days AED" value={form.expectedNext30DaysTaxableTurnoverAED} onChange={(e) => setForm({ ...form, expectedNext30DaysTaxableTurnoverAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Exempt Supplies AED" value={form.exemptSuppliesAED} onChange={(e) => setForm({ ...form, exemptSuppliesAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <button className="w-full py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold">Evaluate Eligibility & Generate PDF</button>
          </form>
        </Card>

        <Card title="Declarations & Eligibility History" className="lg:col-span-2">
          <div className="space-y-3">
            {declarations.map((d) => (
              <div key={d._id} className="p-3.5 rounded-lg border border-slate-200 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-navy-900">{d.declarationNumber}</span> • {d.taxPeriod} •{' '}
                    <strong>{d.eligibilityResult}</strong> ({d.trailing12MonthsTaxableTurnoverAED.toLocaleString()} AED)
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={d.status} />
                    <PdfButton documentId={d.pdfDocumentId} label="PDF" />
                    {d.status !== 'finalized' && (
                      <button
                        onClick={() => {
                          setEditingId(d._id);
                          setEditText(d.declarationContent || '');
                        }}
                        className="px-2.5 py-1 rounded border border-slate-300"
                      >
                        Edit
                      </button>
                    )}
                    {d.status === 'draft' && (
                      <button onClick={() => requestApproval(d._id)} className="px-2.5 py-1 rounded bg-navy-900 text-white">Request Approval</button>
                    )}
                    {d.status === 'approved' && (
                      <button onClick={() => finalize(d._id)} className="px-2.5 py-1 rounded bg-teal-600 text-white">Finalize</button>
                    )}
                  </div>
                </div>
                {d.aiReviewSummary && <p className="text-slate-600">{d.aiReviewSummary}</p>}
                {d.documentChecklist && d.documentChecklist.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {d.documentChecklist.map((chk, idx) => (
                      <span
                        key={idx}
                        className={`px-2 py-0.5 rounded text-[11px] border ${
                          chk.provided ? 'bg-teal-50 text-teal-800 border-teal-200' : 'bg-rose-50 text-rose-800 border-rose-200'
                        }`}
                      >
                        {chk.provided ? '✓' : '✗'} {chk.documentType}
                      </span>
                    ))}
                  </div>
                )}
                {editingId === d._id && (
                  <div className="space-y-2 pt-2">
                    <textarea rows={5} value={editText} onChange={(e) => setEditText(e.target.value)} className="w-full p-2.5 rounded border border-slate-300 font-mono text-xs" />
                    <div className="flex gap-2">
                      <button onClick={() => saveEdit(d._id)} className="px-3 py-1 rounded bg-teal-600 text-white font-semibold">Save & Regenerate PDF</button>
                      <button onClick={() => setEditingId('')} className="px-3 py-1 rounded border border-slate-300">Cancel</button>
                    </div>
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
