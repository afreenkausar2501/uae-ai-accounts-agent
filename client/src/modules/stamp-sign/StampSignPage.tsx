import React, { useEffect, useState } from 'react';
import { Stamp, Upload, Eye } from 'lucide-react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton } from '../../components/ui';

export const StampSignPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [assets, setAssets] = useState<Array<{ _id: string; assetType: string; label: string; authorizedPersonName?: string }>>([]);
  const [documents, setDocuments] = useState<Array<{ _id: string; title: string; module: string; version: number; isStamped: boolean; isSigned: boolean; templateName?: string }>>([]);
  const [assetForm, setAssetForm] = useState({ assetType: 'stamp', label: '', authorizedPersonName: '', authorizedRole: '' });
  const [file, setFile] = useState<File | null>(null);
  const [applyForm, setApplyForm] = useState({
    generatedDocumentId: '',
    stampId: '',
    signatureId: '',
    templateName: 'official-stamp-sign',
    stampX: '380',
    stampY: '90',
    sigX: '70',
    sigY: '95',
    explicitAdminApproval: false,
  });
  const [previewUrl, setPreviewUrl] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const loadPreview = async (docId: string) => {
    if (!docId) {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
      return;
    }
    try {
      const res = await api.get(`/system/files/generated/${docId}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(url);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const load = async () => {
    const [aRes, dRes] = await Promise.all([
      api.get('/modules/stamp-sign/assets', { params: companyId ? { companyId } : undefined }),
      api.get('/modules/stamp-sign/documents', { params: companyId ? { companyId } : undefined }),
    ]);
    setAssets(aRes.data.assets);
    setDocuments(dRes.data.documents);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const uploadAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId || !file) return setError('Select a company and a PNG/JPG stamp or signature image.');
    setError('');
    try {
      const fd = new FormData();
      fd.append('companyId', companyId);
      fd.append('assetType', assetForm.assetType);
      fd.append('label', assetForm.label);
      if (assetForm.authorizedPersonName) fd.append('authorizedPersonName', assetForm.authorizedPersonName);
      if (assetForm.authorizedRole) fd.append('authorizedRole', assetForm.authorizedRole);
      fd.append('file', file);
      await api.post('/modules/stamp-sign/assets', fd);
      setSuccess(`Authorized ${assetForm.assetType} stored securely.`);
      setFile(null);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const applyStampAndSign = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await api.post('/modules/stamp-sign/apply', {
        generatedDocumentId: applyForm.generatedDocumentId,
        stampId: applyForm.stampId || undefined,
        signatureId: applyForm.signatureId || undefined,
        templateName: applyForm.templateName,
        stampPos: { x: Number(applyForm.stampX), y: Number(applyForm.stampY), width: 110, height: 110, page: 1 },
        signaturePos: { x: Number(applyForm.sigX), y: Number(applyForm.sigY), width: 140, height: 55, page: 1 },
        explicitAdminApproval: applyForm.explicitAdminApproval,
      });
      setSuccess(`Stamped & signed PDF generated (v${res.data.document.version}).`);
      await loadPreview(res.data.document._id);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={15}
        title="Create Stamp & Sign"
        description="Securely manage authorized company stamps & signatures, position them on approved PDFs, and maintain versioned signed documents."
      />
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Upload Authorized Stamp / Signature">
          <form onSubmit={uploadAsset} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <select value={assetForm.assetType} onChange={(e) => setAssetForm({ ...assetForm, assetType: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300">
              <option value="stamp">Company Stamp</option>
              <option value="signature">Authorized Signatory Signature</option>
            </select>
            <input required placeholder="Label (e.g., Official Dubai LLC Seal) *" value={assetForm.label} onChange={(e) => setAssetForm({ ...assetForm, label: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input placeholder="Authorized Signatory Name" value={assetForm.authorizedPersonName} onChange={(e) => setAssetForm({ ...assetForm, authorizedPersonName: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="file" accept=".png,.jpg,.jpeg" onChange={(e) => setFile(e.target.files?.[0] || null)} className="w-full" />
            <button className="w-full py-2 rounded-lg bg-navy-900 text-white font-semibold flex items-center justify-center gap-1.5">
              <Upload className="w-3.5 h-3.5" /> Store Authorized Asset
            </button>
          </form>
        </Card>

        <Card title="Apply Stamp & Signature to Approved PDF" className="lg:col-span-2">
          <form onSubmit={applyStampAndSign} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
              <select
                required
                value={applyForm.generatedDocumentId}
                onChange={(e) => {
                  const id = e.target.value;
                  setApplyForm({ ...applyForm, generatedDocumentId: id });
                  loadPreview(id);
                }}
                className="px-3 py-2 rounded-lg border border-slate-300"
              >
                <option value="">Select PDF Document *</option>
                {documents.map((d) => (
                  <option key={d._id} value={d._id}>
                    {d.title} (v{d.version})
                  </option>
                ))}
              </select>
              <select value={applyForm.stampId} onChange={(e) => setApplyForm({ ...applyForm, stampId: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300">
                <option value="">Select Stamp (Optional)</option>
                {assets.filter((a) => a.assetType === 'stamp').map((a) => (
                  <option key={a._id} value={a._id}>{a.label}</option>
                ))}
              </select>
              <select value={applyForm.signatureId} onChange={(e) => setApplyForm({ ...applyForm, signatureId: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300">
                <option value="">Select Signature (Optional)</option>
                {assets.filter((a) => a.assetType === 'signature').map((a) => (
                  <option key={a._id} value={a._id}>{a.label}</option>
                ))}
              </select>
              <select value={applyForm.templateName} onChange={(e) => setApplyForm({ ...applyForm, templateName: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300">
                <option value="official-stamp-sign">Standard Official Seal</option>
                <option value="fta-submission-letterhead">FTA Submission Template</option>
                <option value="uae-tax-invoice-seal">UAE Tax Invoice Seal</option>
              </select>
            </div>
            <div className="grid grid-cols-4 gap-2">
              <input type="number" placeholder="Stamp X" value={applyForm.stampX} onChange={(e) => setApplyForm({ ...applyForm, stampX: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="number" placeholder="Stamp Y" value={applyForm.stampY} onChange={(e) => setApplyForm({ ...applyForm, stampY: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="number" placeholder="Sig X" value={applyForm.sigX} onChange={(e) => setApplyForm({ ...applyForm, sigX: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <input type="number" placeholder="Sig Y" value={applyForm.sigY} onChange={(e) => setApplyForm({ ...applyForm, sigY: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
            </div>
            <label className="flex items-center gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
              <input
                type="checkbox"
                checked={applyForm.explicitAdminApproval}
                onChange={(e) => setApplyForm({ ...applyForm, explicitAdminApproval: e.target.checked })}
              />
              I confirm explicit Administrator authorization to apply this official stamp/signature to the selected approved document.
            </label>
            <div className="flex flex-wrap gap-2">
              <button className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold inline-flex items-center gap-1.5">
                <Stamp className="w-3.5 h-3.5" /> Apply Stamp / Signature & Save Version
              </button>
              {applyForm.generatedDocumentId && (
                <button
                  type="button"
                  onClick={() => loadPreview(applyForm.generatedDocumentId)}
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 font-medium inline-flex items-center gap-1.5"
                >
                  <Eye className="w-3.5 h-3.5" /> Refresh Preview
                </button>
              )}
            </div>
          </form>

          {previewUrl && (
            <div className="mt-4 border border-slate-200 rounded-lg overflow-hidden">
              <div className="bg-slate-100 px-3 py-1.5 text-xs font-semibold text-navy-900">Live Document Preview</div>
              <iframe title="Document Preview" src={previewUrl} className="w-full h-72 bg-white" />
            </div>
          )}

          <div className="mt-5 pt-4 border-t border-slate-200 space-y-2 text-xs">
            <div className="font-semibold text-navy-900">Generated & Signed Document Versions ({documents.length})</div>
            {documents.map((d) => (
              <div key={d._id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-navy-900">{d.title}</span> • v{d.version} • {d.module}
                  {d.isStamped && <span className="ml-2 px-1.5 py-0.5 bg-teal-100 text-teal-800 rounded">Stamped</span>}
                  {d.isSigned && <span className="ml-1 px-1.5 py-0.5 bg-navy-100 text-navy-800 rounded">Signed</span>}
                </div>
                <PdfButton documentId={d._id} label="Preview PDF" />
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
};
