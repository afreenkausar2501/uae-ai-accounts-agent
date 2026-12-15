import React, { useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const CtRegistrationPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [cases, setCases] = useState<Array<{ _id: string; caseNumber: string; legalEntityType: string; tradeLicenseNumber: string; annualRevenueAED: number; mandatoryValidationErrors: string[]; status: string; ftaReferenceNumber?: string; ctTrnIssued?: string; reportDocumentId?: string }>>([]);
  const [form, setForm] = useState({
    legalEntityType: 'LLC',
    annualRevenueAED: '0',
    businessActivity: '',
    authorizedSignatory: '',
  });
  const [trackMap, setTrackMap] = useState<Record<string, { ftaReferenceNumber: string; ctTrnIssued: string }>>({});
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/ct-registration', { params: companyId ? { companyId } : undefined });
    setCases(res.data.cases);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const createCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId) return setError('Select a company.');
    setError('');
    try {
      await api.post('/modules/ct-registration', {
        ...form,
        companyId,
        annualRevenueAED: Number(form.annualRevenueAED),
      });
      setSuccess('Corporate Tax registration case & declaration generated.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const requestApproval = async (id: string) => {
    await api.post(`/modules/ct-registration/${id}/request-approval`);
    setSuccess('CT registration submitted for Admin approval.');
    await load();
  };

  const updateTracking = async (id: string, status: 'submitted' | 'registered') => {
    setError('');
    try {
      const t = trackMap[id] || { ftaReferenceNumber: '', ctTrnIssued: '' };
      await api.patch(`/modules/ct-registration/${id}/tracking`, {
        status,
        ftaReferenceNumber: t.ftaReferenceNumber || undefined,
        ctTrnIssued: t.ctTrnIssued || undefined,
      });
      setSuccess(`CT registration case updated to ${status}.`);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={10}
        title="Corporate Tax (CT) Registration"
        description="Prepare UAE Corporate Tax registration applications, validate mandatory documents, generate declarations, and obtain Admin approval."
      />
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="New CT Registration Case">
          <form onSubmit={createCase} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <select value={form.legalEntityType} onChange={(e) => setForm({ ...form, legalEntityType: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300">
              <option value="LLC">Mainland LLC</option>
              <option value="FreeZone">Free Zone Person</option>
              <option value="SoleEstablishment">Sole Establishment</option>
              <option value="Branch">Branch</option>
              <option value="PJSC">PJSC</option>
            </select>
            <input type="number" step="0.01" placeholder="Annual Revenue (AED)" value={form.annualRevenueAED} onChange={(e) => setForm({ ...form, annualRevenueAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input required placeholder="Business Activity *" value={form.businessActivity} onChange={(e) => setForm({ ...form, businessActivity: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input required placeholder="Authorized Signatory *" value={form.authorizedSignatory} onChange={(e) => setForm({ ...form, authorizedSignatory: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold">Prepare CT Registration Case</button>
          </form>
        </Card>

        <Card title="Corporate Tax Registration Cases" className="lg:col-span-2">
          <div className="space-y-3">
            {cases.map((c) => (
              <div key={c._id} className="p-3.5 rounded-lg border border-slate-200 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-navy-900">{c.caseNumber}</span> • {c.legalEntityType} • License: {c.tradeLicenseNumber}
                    {c.ftaReferenceNumber && <span className="ml-2 text-slate-500">FTA Ref: {c.ftaReferenceNumber}</span>}
                    {c.ctTrnIssued && <span className="ml-2 font-mono text-teal-700">CT TRN: {c.ctTrnIssued}</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={c.status} />
                    <PdfButton documentId={c.reportDocumentId} label="Declaration PDF" />
                    {c.status === 'draft' && (
                      <button onClick={() => requestApproval(c._id)} className="px-2.5 py-1 rounded bg-navy-900 text-white">Request Approval</button>
                    )}
                  </div>
                </div>
                {c.mandatoryValidationErrors.length > 0 && (
                  <div className="bg-amber-50 text-amber-800 p-2 rounded">Missing/Validation: {c.mandatoryValidationErrors.join(' | ')}</div>
                )}
                {(c.status === 'approved_for_submission' || c.status === 'submitted') && (
                  <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                    <input
                      placeholder="FTA Reference #"
                      value={trackMap[c._id]?.ftaReferenceNumber || ''}
                      onChange={(e) => setTrackMap((m) => ({ ...m, [c._id]: { ...m[c._id], ftaReferenceNumber: e.target.value, ctTrnIssued: m[c._id]?.ctTrnIssued || '' } }))}
                      className="px-2.5 py-1 rounded border border-slate-300"
                    />
                    <input
                      placeholder="Issued CT TRN"
                      value={trackMap[c._id]?.ctTrnIssued || ''}
                      onChange={(e) => setTrackMap((m) => ({ ...m, [c._id]: { ...m[c._id], ftaReferenceNumber: m[c._id]?.ftaReferenceNumber || '', ctTrnIssued: e.target.value } }))}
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
