import React, { useState } from 'react';
import { ShieldAlert, CheckCircle2, XCircle } from 'lucide-react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const DataVerificationPage: React.FC = () => {
  const { companies, refresh } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [result, setResult] = useState<{
    summary: { recordsChecked: number; documentsChecked: number; duplicateRecordCount: number; anomalyCount: number; issuesCount: number };
    issues: Array<{ severity: string; category: string; message: string }>;
    aiNarrative: string;
    reportDocumentId: string;
  } | null>(null);

  const selectedCompany = companies.find((c) => c._id === companyId);

  const runVerification = async () => {
    if (!companyId) return setError('Please select a company to verify.');
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      const res = await api.post(`/modules/data-verification/verify/${companyId}`);
      setResult(res.data);
      setSuccess('Verification audit completed and PDF report generated.');
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (status: 'verified' | 'rejected' | 'pending_review') => {
    if (!companyId) return;
    setError('');
    try {
      await api.patch(`/modules/data-verification/company/${companyId}/status`, { status, notes });
      setSuccess(`Company marked as ${status.replace('_', ' ')}.`);
      await refresh();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={2}
        title="Data Verification & Anomaly Detection"
        description="Validate UAE TRN format, detect duplicate entries, compare uploaded documents against entered data, and generate verification reports."
      />

      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <Card title="Select Company & Run Verification Audit">
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
          <div className="flex-1">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
          </div>
          <button
            onClick={runVerification}
            disabled={busy || !companyId}
            className="px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold disabled:opacity-50"
          >
            {busy ? 'Running Verification...' : 'Run Full Verification Audit'}
          </button>
          {result?.reportDocumentId && <PdfButton documentId={result.reportDocumentId} label="Download Verification PDF" />}
        </div>

        {selectedCompany && (
          <div className="mt-4 pt-4 border-t border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="text-xs space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-navy-900">{selectedCompany.name}</span>
                <StatusBadge status={selectedCompany.verificationStatus} />
              </div>
              <div className="text-slate-500">
                TRN: {selectedCompany.trn || 'Missing'} • Trade License: {selectedCompany.tradeLicenseNumber}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                placeholder="Verification notes..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
              />
              <button onClick={() => setStatus('verified')} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" /> Mark Verified
              </button>
              <button onClick={() => setStatus('pending_review')} className="px-3 py-1.5 rounded-lg bg-amber-500 text-white text-xs font-semibold">
                Pending Review
              </button>
              <button onClick={() => setStatus('rejected')} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold">
                <XCircle className="w-3.5 h-3.5" /> Reject
              </button>
            </div>
          </div>
        )}
      </Card>

      {result && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <Card title="Audit Metrics" className="lg:col-span-1">
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between"><dt className="text-slate-500">Financial Records Checked</dt><dd className="font-bold">{result.summary.recordsChecked}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Uploaded Documents Checked</dt><dd className="font-bold">{result.summary.documentsChecked}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Duplicate Records</dt><dd className="font-bold text-rose-600">{result.summary.duplicateRecordCount}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">AI / Statistical Anomalies</dt><dd className="font-bold text-amber-600">{result.summary.anomalyCount}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Total Issues Found</dt><dd className="font-bold">{result.summary.issuesCount}</dd></div>
            </dl>
            <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-600">
              <div className="font-semibold text-navy-900 mb-1">AI & Rule Narrative</div>
              {result.aiNarrative}
            </div>
          </Card>

          <Card title="Detected Discrepancies & Issues" className="lg:col-span-2">
            {result.issues.length === 0 ? (
              <p className="text-sm text-teal-700 font-medium">No discrepancies or anomalies found.</p>
            ) : (
              <div className="space-y-2">
                {result.issues.map((issue, idx) => (
                  <div key={idx} className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-start gap-2.5 text-xs">
                    <ShieldAlert className={`w-4 h-4 shrink-0 mt-0.5 ${issue.severity === 'high' ? 'text-rose-600' : 'text-amber-600'}`} />
                    <div>
                      <div className="font-semibold text-navy-900">
                        [{issue.severity.toUpperCase()}] {issue.category}
                      </div>
                      <div className="text-slate-600 mt-0.5">{issue.message}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
};
