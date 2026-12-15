import React, { useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const DeregistrationDeclarationPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [declarations, setDeclarations] = useState<Array<{ _id: string; declarationNumber: string; taxType: string; effectiveDate: string; declarationContent: string; status: string; pdfDocumentId?: string }>>([]);
  const [editingId, setEditingId] = useState('');
  const [editText, setEditText] = useState('');
  const [form, setForm] = useState({
    taxType: 'VAT',
    reason: 'Cessation of taxable supplies in UAE',
    effectiveDate: new Date().toISOString().slice(0, 10),
    finalTaxableTurnoverAED: '0',
    finalAssetsValueAED: '0',
    finalLiabilitiesAED: '0',
  });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/deregistration-declaration', { params: companyId ? { companyId } : undefined });
    setDeclarations(res.data.declarations);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const generateDecl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId) return setError('Select a company.');
    setError('');
    try {
      await api.post('/modules/deregistration-declaration', {
        ...form,
        companyId,
        finalTaxableTurnoverAED: Number(form.finalTaxableTurnoverAED),
        finalAssetsValueAED: Number(form.finalAssetsValueAED),
        finalLiabilitiesAED: Number(form.finalLiabilitiesAED),
      });
      setSuccess('Deregistration declaration generated and exported to PDF.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const saveEdit = async (id: string) => {
    await api.put(`/modules/deregistration-declaration/${id}`, { declarationContent: editText });
    setEditingId('');
    setSuccess('Declaration edited and PDF regenerated.');
    await load();
  };

  const requestApproval = async (id: string) => {
    await api.post(`/modules/deregistration-declaration/${id}/request-approval`);
    setSuccess('Submitted for Admin approval.');
    await load();
  };

  const finalize = async (id: string) => {
    try {
      await api.post(`/modules/deregistration-declaration/${id}/finalize`);
      setSuccess('Deregistration declaration finalized.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={14}
        title="Declaration for De-Registration"
        description="Auto-generate formal VAT & Corporate Tax deregistration declarations, edit as Admin, export PDF, and finalize after approval."
      />
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Generate Deregistration Declaration">
          <form onSubmit={generateDecl} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <select value={form.taxType} onChange={(e) => setForm({ ...form, taxType: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300">
              <option value="VAT">VAT</option>
              <option value="CorporateTax">Corporate Tax</option>
            </select>
            <input type="date" value={form.effectiveDate} onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input required placeholder="Reason *" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Final Taxable Turnover AED" value={form.finalTaxableTurnoverAED} onChange={(e) => setForm({ ...form, finalTaxableTurnoverAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <input type="number" step="0.01" placeholder="Final Assets AED" value={form.finalAssetsValueAED} onChange={(e) => setForm({ ...form, finalAssetsValueAED: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="number" step="0.01" placeholder="Final Liabilities AED" value={form.finalLiabilitiesAED} onChange={(e) => setForm({ ...form, finalLiabilitiesAED: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold">Auto-Generate Declaration</button>
          </form>
        </Card>

        <Card title="Declaration History" className="lg:col-span-2">
          <div className="space-y-4">
            {declarations.map((d) => (
              <div key={d._id} className="p-3.5 rounded-lg border border-slate-200 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-navy-900">{d.declarationNumber}</span> • {d.taxType} • Effective: {new Date(d.effectiveDate).toISOString().slice(0, 10)}
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={d.status} />
                    <PdfButton documentId={d.pdfDocumentId} label="Export PDF" />
                    <button onClick={() => { setEditingId(d._id); setEditText(d.declarationContent); }} className="px-2.5 py-1 rounded border border-slate-300">Edit</button>
                    {d.status === 'draft' && <button onClick={() => requestApproval(d._id)} className="px-2.5 py-1 rounded bg-navy-900 text-white">Request Approval</button>}
                    {d.status === 'approved' && <button onClick={() => finalize(d._id)} className="px-2.5 py-1 rounded bg-teal-600 text-white">Finalize</button>}
                  </div>
                </div>
                {editingId === d._id ? (
                  <div className="space-y-2">
                    <textarea rows={6} value={editText} onChange={(e) => setEditText(e.target.value)} className="w-full p-2.5 rounded border border-slate-300 font-mono text-xs" />
                    <button onClick={() => saveEdit(d._id)} className="px-3 py-1 rounded bg-teal-600 text-white font-semibold">Save & Regenerate PDF</button>
                  </div>
                ) : (
                  <pre className="whitespace-pre-wrap bg-slate-50 p-3 rounded border border-slate-100 max-h-40 overflow-y-auto font-sans">{d.declarationContent}</pre>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
};
