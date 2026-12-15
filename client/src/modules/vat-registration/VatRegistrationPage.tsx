import React, { useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const VatRegistrationPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [cases, setCases] = useState<Array<{ _id: string; caseNumber: string; businessDetails: { legalName: string }; ftaReferenceNumber?: string; trnIssued?: string; status: string; verificationIssues: string[]; reportDocumentId?: string }>>([]);
  const [form, setForm] = useState({ businessActivities: '', authorizedSignatory: '', iban: '', notes: '' });
  const [trackMap, setTrackMap] = useState<Record<string, { ftaReferenceNumber: string; trnIssued: string }>>({});
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/vat-registration', { params: companyId ? { companyId } : undefined });
    setCases(res.data.cases);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const createCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId) return setError('Select a company first.');
    setError('');
    try {
      await api.post('/modules/vat-registration', { ...form, companyId });
      setSuccess('VAT registration case & pre-submission report created.');
      setForm({ businessActivities: '', authorizedSignatory: '', iban: '', notes: '' });
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const requestApproval = async (id: string) => {
    await api.post(`/modules/vat-registration/${id}/request-approval`);
    setSuccess('Submitted for Admin approval prior to external submission.');
    await load();
  };

  const updateTracking = async (id: string, status: 'submitted' | 'registered') => {
    setError('');
    try {
      const t = trackMap[id] || { ftaReferenceNumber: '', trnIssued: '' };
      await api.patch(`/modules/vat-registration/${id}/tracking`, {
        status,
        ftaReferenceNumber: t.ftaReferenceNumber || undefined,
        trnIssued: t.trnIssued || undefined,
        submissionDate: new Date().toISOString(),
      });
      setSuccess(`Case updated to ${status}.`);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={6}
        title="VAT Registration Workflow"
        description="Manage UAE VAT registration cases, verify documents, track FTA reference numbers & TRN issuance with Admin approval gating."
      />
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Create VAT Registration Case">
          <form onSubmit={createCase} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <input required placeholder="Business Activities *" value={form.businessActivities} onChange={(e) => setForm({ ...form, businessActivities: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input required placeholder="Authorized Signatory Name *" value={form.authorizedSignatory} onChange={(e) => setForm({ ...form, authorizedSignatory: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input placeholder="UAE IBAN (AE...)" value={form.iban} onChange={(e) => setForm({ ...form, iban: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <textarea placeholder="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" rows={2} />
            <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold">Create VAT Case & Report</button>
          </form>
        </Card>

        <Card title="VAT Registration Cases" className="lg:col-span-2">
          <div className="space-y-3">
            {cases.map((c) => (
              <div key={c._id} className="p-3.5 rounded-lg border border-slate-200 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-navy-900">{c.caseNumber}</span> — {c.businessDetails.legalName}
                    {c.ftaReferenceNumber && <span className="ml-2 text-slate-500">FTA Ref: {c.ftaReferenceNumber}</span>}
                    {c.trnIssued && <span className="ml-2 font-mono text-teal-700">TRN: {c.trnIssued}</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={c.status} />
                    <PdfButton documentId={c.reportDocumentId} label="Report" />
                    {c.status === 'draft' && (
                      <button onClick={() => requestApproval(c._id)} className="px-2.5 py-1 rounded bg-navy-900 text-white">Request Approval</button>
                    )}
                  </div>
                </div>
                {c.verificationIssues.length > 0 && (
                  <div className="text-amber-700 bg-amber-50 px-2.5 py-1.5 rounded">Issues: {c.verificationIssues.join(' | ')}</div>
                )}
                {(c.status === 'approved_for_submission' || c.status === 'submitted') && (
                  <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                    <input
                      placeholder="FTA Reference #"
                      value={trackMap[c._id]?.ftaReferenceNumber || ''}
                      onChange={(e) => setTrackMap((m) => ({ ...m, [c._id]: { ...m[c._id], ftaReferenceNumber: e.target.value, trnIssued: m[c._id]?.trnIssued || '' } }))}
                      className="px-2.5 py-1 rounded border border-slate-300"
                    />
                    <input
                      placeholder="Issued TRN (100...)"
                      value={trackMap[c._id]?.trnIssued || ''}
                      onChange={(e) => setTrackMap((m) => ({ ...m, [c._id]: { ...m[c._id], ftaReferenceNumber: m[c._id]?.ftaReferenceNumber || '', trnIssued: e.target.value } }))}
                      className="px-2.5 py-1 rounded border border-slate-300"
                    />
                    <button onClick={() => updateTracking(c._id, 'submitted')} className="px-2.5 py-1 rounded bg-navy-900 text-white">Mark Submitted</button>
                    <button onClick={() => updateTracking(c._id, 'registered')} className="px-2.5 py-1 rounded bg-teal-600 text-white">Mark Registered</button>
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
