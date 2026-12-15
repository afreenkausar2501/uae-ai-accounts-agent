import React, { useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const FtaReconsiderationPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [letters, setLetters] = useState<Array<{ _id: string; letterNumber: string; taxType: string; ftaDecisionReference: string; penaltyAmountAED: number; draftContent: string; generatedByAI: boolean; aiProviderUsed?: string; status: string; pdfDocumentId?: string }>>([]);
  const [editingId, setEditingId] = useState('');
  const [editBody, setEditBody] = useState('');
  const [form, setForm] = useState({
    taxType: 'VAT',
    ftaDecisionReference: '',
    ftaDecisionDate: new Date().toISOString().slice(0, 10),
    assessmentNumber: '',
    penaltyAmountAED: '10000',
    reasonForReconsideration: '',
    legalGroundsSummary: '',
  });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/fta-reconsideration', { params: companyId ? { companyId } : undefined });
    setLetters(res.data.letters);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const generateLetter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId) return setError('Select a company.');
    setError('');
    try {
      const res = await api.post('/modules/fta-reconsideration', {
        ...form,
        companyId,
        penaltyAmountAED: Number(form.penaltyAmountAED),
      });
      setSuccess(`FTA Reconsideration Letter ${res.data.letter.letterNumber} drafted.`);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const saveEdit = async (id: string) => {
    await api.put(`/modules/fta-reconsideration/${id}`, { draftContent: editBody });
    setEditingId('');
    setSuccess('Letter content updated and PDF regenerated.');
    await load();
  };

  const requestApproval = async (id: string) => {
    await api.post(`/modules/fta-reconsideration/${id}/request-approval`);
    setSuccess('Reconsideration letter submitted for Admin approval.');
    await load();
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={12}
        title="Tax Reconsideration Letter for FTA"
        description="Draft formal UAE Federal Tax Authority reconsideration letters with AI assistance, admin editing, PDF export, and approval gating."
      />
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Draft FTA Reconsideration Letter">
          <form onSubmit={generateLetter} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <div className="grid grid-cols-2 gap-2">
              <select value={form.taxType} onChange={(e) => setForm({ ...form, taxType: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300">
                <option value="VAT">VAT</option>
                <option value="CorporateTax">Corporate Tax</option>
                <option value="Excise">Excise Tax</option>
              </select>
              <input type="date" value={form.ftaDecisionDate} onChange={(e) => setForm({ ...form, ftaDecisionDate: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <input required placeholder="FTA Decision Reference *" value={form.ftaDecisionReference} onChange={(e) => setForm({ ...form, ftaDecisionReference: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <input placeholder="Assessment #" value={form.assessmentNumber} onChange={(e) => setForm({ ...form, assessmentNumber: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="number" step="0.01" placeholder="Penalty AED" value={form.penaltyAmountAED} onChange={(e) => setForm({ ...form, penaltyAmountAED: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <textarea required rows={3} placeholder="Reason for Reconsideration *" value={form.reasonForReconsideration} onChange={(e) => setForm({ ...form, reasonForReconsideration: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <textarea rows={2} placeholder="Supporting Legal Grounds (optional)" value={form.legalGroundsSummary} onChange={(e) => setForm({ ...form, legalGroundsSummary: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold">Generate Formal Letter & PDF</button>
          </form>
        </Card>

        <Card title="Letter Drafts & History" className="lg:col-span-2">
          <div className="space-y-4">
            {letters.map((l) => (
              <div key={l._id} className="p-3.5 rounded-lg border border-slate-200 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-navy-900">{l.letterNumber}</span> • {l.taxType} • Ref: {l.ftaDecisionReference} •{' '}
                    <strong>{l.penaltyAmountAED.toLocaleString()} AED</strong>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={l.status} />
                    <PdfButton documentId={l.pdfDocumentId} label="Export PDF" />
                    <button
                      onClick={() => {
                        setEditingId(l._id);
                        setEditBody(l.draftContent);
                      }}
                      className="px-2.5 py-1 rounded border border-slate-300"
                    >
                      Edit
                    </button>
                    {l.status === 'draft' && (
                      <button onClick={() => requestApproval(l._id)} className="px-2.5 py-1 rounded bg-navy-900 text-white">Request Approval</button>
                    )}
                  </div>
                </div>
                {editingId === l._id ? (
                  <div className="space-y-2">
                    <textarea rows={8} value={editBody} onChange={(e) => setEditBody(e.target.value)} className="w-full p-2.5 rounded border border-slate-300 font-mono text-xs" />
                    <div className="flex gap-2">
                      <button onClick={() => saveEdit(l._id)} className="px-3 py-1 rounded bg-teal-600 text-white font-semibold">Save & Regenerate PDF</button>
                      <button onClick={() => setEditingId('')} className="px-3 py-1 rounded border border-slate-300">Cancel</button>
                    </div>
                  </div>
                ) : (
                  <pre className="whitespace-pre-wrap bg-slate-50 p-3 rounded border border-slate-100 max-h-48 overflow-y-auto font-sans">{l.draftContent}</pre>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
};
