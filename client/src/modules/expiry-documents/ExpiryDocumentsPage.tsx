import React, { useEffect, useState } from 'react';
import { Upload } from 'lucide-react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const ExpiryDocumentsPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [bucket, setBucket] = useState('');
  const [documents, setDocuments] = useState<Array<{ _id: string; companyId?: { name: string }; documentType: string; title: string; expiryDate?: string; expiryStatus: string; status: string }>>([]);
  const [summary, setSummary] = useState({ expired: 0, expiring30: 0, expiring60: 0, expiring90: 0, valid: 0 });
  const [form, setForm] = useState({ documentType: 'trade_license', title: '', expiryDate: '' });
  const [file, setFile] = useState<File | null>(null);
  const [reportId, setReportId] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/expiry-documents', { params: bucket ? { bucket } : undefined });
    setDocuments(res.data.documents);
    setSummary(res.data.summary);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [bucket]);

  const uploadDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId || !file) return setError('Select a company and a file.');
    setError('');
    try {
      const fd = new FormData();
      fd.append('companyId', companyId);
      fd.append('documentType', form.documentType);
      if (form.title) fd.append('title', form.title);
      if (form.expiryDate) fd.append('expiryDate', form.expiryDate);
      fd.append('file', file);
      const res = await api.post('/modules/expiry-documents/upload', fd);
      setSuccess(`Document uploaded (${res.data.extractionMethod}). Detected expiry: ${res.data.ocrExtracted?.expiryDate || form.expiryDate || 'None'}.`);
      setFile(null);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const markRenewed = async (id: string) => {
    await api.patch(`/modules/expiry-documents/${id}/status`, { status: 'renewed' });
    setSuccess('Document marked as renewed.');
    await load();
  };

  const generateReport = async () => {
    if (!companyId) return setError('Select a company to generate its expiry report.');
    const res = await api.post(`/modules/expiry-documents/report/${companyId}`);
    setReportId(res.data.reportDocumentId);
    setSuccess('Expiry report PDF generated.');
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={9}
        title="Finding Expiry Documents"
        description="Upload trade licenses, VAT & CT certificates, extract expiry dates via OCR, and monitor 30/60/90-day expirations."
        right={
          <div className="flex items-center gap-2">
            <button onClick={generateReport} className="px-3 py-2 rounded-lg bg-navy-900 text-white text-xs font-semibold">
              Generate Expiry Report
            </button>
            {reportId && <PdfButton documentId={reportId} label="Download Report" />}
          </div>
        }
      />

      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
        {[
          { label: 'Expired', val: summary.expired, key: 'expired', cls: 'border-rose-200 bg-rose-50 text-rose-800' },
          { label: 'Expiring <= 30d', val: summary.expiring30, key: 'expiring_30', cls: 'border-amber-200 bg-amber-50 text-amber-800' },
          { label: 'Expiring <= 60d', val: summary.expiring60, key: 'expiring_60', cls: 'border-amber-200 bg-amber-50/60 text-amber-800' },
          { label: 'Expiring <= 90d', val: summary.expiring90, key: 'expiring_90', cls: 'border-slate-200 bg-white text-navy-900' },
          { label: 'Valid', val: summary.valid, key: '', cls: 'border-teal-200 bg-teal-50 text-teal-800' },
        ].map((b) => (
          <button
            key={b.label}
            onClick={() => setBucket(bucket === b.key ? '' : b.key)}
            className={`p-3 rounded-xl border text-left transition ${b.cls}`}
          >
            <div className="text-xl font-bold">{b.val}</div>
            <div className="font-medium">{b.label}</div>
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Upload Company Document (OCR)">
          <form onSubmit={uploadDoc} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <select value={form.documentType} onChange={(e) => setForm({ ...form, documentType: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300">
              <option value="trade_license">Trade License</option>
              <option value="vat_certificate">VAT Certificate</option>
              <option value="ct_certificate">Corporate Tax Certificate</option>
              <option value="emirates_id">Emirates ID</option>
              <option value="passport">Passport</option>
              <option value="moa">MOA</option>
              <option value="other">Other</option>
            </select>
            <input placeholder="Document Title (optional)" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="date" title="Override Expiry Date (optional — OCR attempts auto-detect)" value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" onChange={(e) => setFile(e.target.files?.[0] || null)} className="w-full" />
            <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold flex items-center justify-center gap-1.5">
              <Upload className="w-3.5 h-3.5" /> Upload & Extract Expiry
            </button>
          </form>
        </Card>

        <Card title="Document Expiry Register" className="lg:col-span-2">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3">Title</th>
                  <th className="py-2 px-3">Company</th>
                  <th className="py-2 px-3">Type</th>
                  <th className="py-2 px-3">Expiry</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {documents.map((d) => (
                  <tr key={d._id}>
                    <td className="py-2 px-3 font-semibold text-navy-900">{d.title}</td>
                    <td className="py-2 px-3">{d.companyId?.name || '—'}</td>
                    <td className="py-2 px-3">{d.documentType.replace(/_/g, ' ')}</td>
                    <td className="py-2 px-3">{d.expiryDate ? new Date(d.expiryDate).toISOString().slice(0, 10) : 'N/A'}</td>
                    <td className="py-2 px-3"><StatusBadge status={d.expiryStatus} /></td>
                    <td className="py-2 px-3">
                      {d.status !== 'renewed' && (
                        <button onClick={() => markRenewed(d._id)} className="text-teal-700 hover:underline font-medium">Mark Renewed</button>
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
