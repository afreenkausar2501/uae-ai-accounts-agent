import React, { useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, StatusBadge } from '../../components/ui';

export const DeregistrationPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [cases, setCases] = useState<Array<{ _id: string; caseNumber: string; taxType: string; eligibleForDeregistration: boolean; eligibilityNotes: string; missingDocuments: string[]; ftaReferenceNumber?: string; status: string }>>([]);
  const [form, setForm] = useState({
    taxType: 'VAT',
    reason: 'Turnover dropped below mandatory threshold / business cessation',
    cessationOrThresholdDate: new Date().toISOString().slice(0, 10),
    trailing12MonthsTurnoverAED: '120000',
    outstandingTaxLiabilityAED: '0',
    outstandingReturnsCount: '0',
  });
  const [trackRefMap, setTrackRefMap] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/deregistration', { params: companyId ? { companyId } : undefined });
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
      await api.post('/modules/deregistration', {
        ...form,
        companyId,
        trailing12MonthsTurnoverAED: Number(form.trailing12MonthsTurnoverAED),
        outstandingTaxLiabilityAED: Number(form.outstandingTaxLiabilityAED),
        outstandingReturnsCount: Number(form.outstandingReturnsCount),
      });
      setSuccess('Deregistration case evaluated and created.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const requestApproval = async (id: string) => {
    await api.post(`/modules/deregistration/${id}/request-approval`);
    setSuccess('Deregistration case submitted for Admin approval.');
    await load();
  };

  const updateTracking = async (id: string, status: 'submitted' | 'deregistered') => {
    setError('');
    try {
      await api.patch(`/modules/deregistration/${id}/tracking`, {
        status,
        ftaReferenceNumber: trackRefMap[id] || undefined,
      });
      setSuccess(`Deregistration case marked as ${status}.`);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={13}
        title="VAT & Corporate Tax De-Registration"
        description="Check UAE deregistration eligibility, verify outstanding obligations, detect missing documents, and manage Admin approval."
      />
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="New Deregistration Case">
          <form onSubmit={createCase} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <select value={form.taxType} onChange={(e) => setForm({ ...form, taxType: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300">
              <option value="VAT">VAT Deregistration</option>
              <option value="CorporateTax">Corporate Tax Deregistration</option>
            </select>
            <input type="date" value={form.cessationOrThresholdDate} onChange={(e) => setForm({ ...form, cessationOrThresholdDate: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input required placeholder="Reason *" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="12M Turnover AED" value={form.trailing12MonthsTurnoverAED} onChange={(e) => setForm({ ...form, trailing12MonthsTurnoverAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <input type="number" step="0.01" placeholder="Outstanding Tax AED" value={form.outstandingTaxLiabilityAED} onChange={(e) => setForm({ ...form, outstandingTaxLiabilityAED: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="number" placeholder="Pending Returns" value={form.outstandingReturnsCount} onChange={(e) => setForm({ ...form, outstandingReturnsCount: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold">Evaluate Eligibility & Create Case</button>
          </form>
        </Card>

        <Card title="Deregistration Cases" className="lg:col-span-2">
          <div className="space-y-3">
            {cases.map((c) => (
              <div key={c._id} className="p-3.5 rounded-lg border border-slate-200 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-navy-900">{c.caseNumber}</span> • {c.taxType} •{' '}
                    <span className={c.eligibleForDeregistration ? 'text-teal-700 font-semibold' : 'text-rose-700 font-semibold'}>
                      {c.eligibleForDeregistration ? 'Eligible' : 'Not Eligible / Blocked'}
                    </span>
                    {c.ftaReferenceNumber && <span className="ml-2 text-slate-500">FTA Ref: {c.ftaReferenceNumber}</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={c.status} />
                    {c.status === 'draft' && (
                      <button onClick={() => requestApproval(c._id)} className="px-2.5 py-1 rounded bg-navy-900 text-white">Request Approval</button>
                    )}
                  </div>
                </div>
                <p className="text-slate-600">{c.eligibilityNotes}</p>
                {c.missingDocuments.length > 0 && (
                  <div className="bg-amber-50 text-amber-800 p-2 rounded">Missing Documents: {c.missingDocuments.join(', ')}</div>
                )}
                {(c.status === 'approved_for_submission' || c.status === 'submitted') && (
                  <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                    <input
                      placeholder="FTA Reference #"
                      value={trackRefMap[c._id] || ''}
                      onChange={(e) => setTrackRefMap((m) => ({ ...m, [c._id]: e.target.value }))}
                      className="px-2.5 py-1 rounded border border-slate-300"
                    />
                    <button onClick={() => updateTracking(c._id, 'submitted')} className="px-2.5 py-1 rounded bg-navy-900 text-white">Mark Submitted</button>
                    <button onClick={() => updateTracking(c._id, 'deregistered')} className="px-2.5 py-1 rounded bg-teal-600 text-white">Mark Deregistered</button>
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
