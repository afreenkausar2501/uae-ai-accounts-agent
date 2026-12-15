import React, { useEffect, useState } from 'react';
import { Upload, Plus, Building2, Pencil, History, X } from 'lucide-react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { Company, EntryHistoryItem, FinancialRecord } from '../../types';
import { AlertBanner, Card, CompanySelect, ModuleHeader, StatusBadge } from '../../components/ui';

export const DataEntryPage: React.FC = () => {
  const { companies, refresh: refreshCompanies } = useCompanies();
  const [tab, setTab] = useState<'company' | 'financial' | 'counterparty' | 'upload'>('company');
  const [records, setRecords] = useState<FinancialRecord[]>([]);
  const [customers, setCustomers] = useState<Array<{ _id: string; name: string; trn?: string; email?: string }>>([]);
  const [suppliers, setSuppliers] = useState<Array<{ _id: string; name: string; trn?: string; email?: string }>>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState('');
  const [editingCompanyId, setEditingCompanyId] = useState('');
  const [editingRecordId, setEditingRecordId] = useState('');
  const [historyView, setHistoryView] = useState<{ title: string; items: EntryHistoryItem[] } | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const [companyForm, setCompanyForm] = useState({
    name: '',
    trn: '',
    tradeLicenseNumber: '',
    tradeLicenseExpiry: '',
    emirate: 'Dubai',
    address: '',
    email: '',
    phone: '',
    vatRegistered: false,
    ctRegistered: false,
  });

  const [finForm, setFinForm] = useState({
    type: 'income',
    category: 'Consulting Revenue',
    description: '',
    referenceNumber: '',
    transactionDate: new Date().toISOString().slice(0, 10),
    amountAED: '',
    vatRate: '5',
    vatCategory: 'standard_5',
    deductibleForCT: true,
    counterpartyName: '',
  });

  const [cpType, setCpType] = useState<'customers' | 'suppliers'>('customers');
  const [cpForm, setCpForm] = useState({ name: '', trn: '', email: '', phone: '', address: '' });

  const [extractResult, setExtractResult] = useState<{
    fileName: string;
    extractionMethod: string;
    aiMode: string;
    aiStatusMessage: string;
    detectedFields: Record<string, unknown>;
    rowsPreview: Array<Record<string, unknown>>;
  } | null>(null);

  const loadSubData = async () => {
    const [recRes, custRes, supRes] = await Promise.all([
      api.get('/modules/data-entry/financial-records', { params: selectedCompanyId ? { companyId: selectedCompanyId } : undefined }),
      api.get('/modules/data-entry/customers', { params: selectedCompanyId ? { companyId: selectedCompanyId } : undefined }),
      api.get('/modules/data-entry/suppliers', { params: selectedCompanyId ? { companyId: selectedCompanyId } : undefined }),
    ]);
    setRecords(recRes.data.records);
    setCustomers(custRes.data.customers);
    setSuppliers(supRes.data.suppliers);
  };

  useEffect(() => {
    loadSubData().catch(() => {});
  }, [selectedCompanyId]);

  const resetCompanyForm = () => {
    setEditingCompanyId('');
    setCompanyForm({
      name: '',
      trn: '',
      tradeLicenseNumber: '',
      tradeLicenseExpiry: '',
      emirate: 'Dubai',
      address: '',
      email: '',
      phone: '',
      vatRegistered: false,
      ctRegistered: false,
    });
  };

  const startEditCompany = (c: Company) => {
    setEditingCompanyId(c._id);
    setCompanyForm({
      name: c.name,
      trn: c.trn || '',
      tradeLicenseNumber: c.tradeLicenseNumber,
      tradeLicenseExpiry: c.tradeLicenseExpiry ? new Date(c.tradeLicenseExpiry).toISOString().slice(0, 10) : '',
      emirate: c.emirate,
      address: c.address,
      email: c.email,
      phone: c.phone,
      vatRegistered: c.vatRegistered,
      ctRegistered: c.ctRegistered,
    });
  };

  const saveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      if (editingCompanyId) {
        const res = await api.put(`/modules/data-entry/companies/${editingCompanyId}`, companyForm);
        setSuccess(`Company "${res.data.company.name}" updated and entry history recorded.`);
      } else {
        const res = await api.post('/modules/data-entry/companies', companyForm);
        setSuccess(`Company "${res.data.company.name}" created (${res.data.company.companyCode}).`);
      }
      resetCompanyForm();
      await refreshCompanies();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const startEditRecord = (r: FinancialRecord) => {
    const cid = typeof r.companyId === 'string' ? r.companyId : r.companyId._id;
    setSelectedCompanyId(cid);
    setEditingRecordId(r._id);
    setFinForm({
      type: r.type,
      category: r.category,
      description: r.description,
      referenceNumber: r.referenceNumber || '',
      transactionDate: new Date(r.transactionDate).toISOString().slice(0, 10),
      amountAED: String(r.amountAED),
      vatRate: String(r.vatRate),
      vatCategory: r.vatCategory,
      deductibleForCT: r.deductibleForCT,
      counterpartyName: '',
    });
  };

  const saveFinancialRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCompanyId && !editingRecordId) return setError('Select a company first.');
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      if (editingRecordId) {
        await api.put(`/modules/data-entry/financial-records/${editingRecordId}`, {
          ...finForm,
          amountAED: Number(finForm.amountAED),
          vatRate: Number(finForm.vatRate),
        });
        setSuccess('Financial record updated and entry history recorded.');
        setEditingRecordId('');
      } else {
        await api.post('/modules/data-entry/financial-records', {
          ...finForm,
          companyId: selectedCompanyId,
          amountAED: Number(finForm.amountAED),
          vatRate: Number(finForm.vatRate),
        });
        setSuccess('Financial record saved with VAT calculation.');
      }
      setFinForm({ ...finForm, description: '', referenceNumber: '', amountAED: '' });
      await loadSubData();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const createCounterparty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCompanyId) return setError('Select a company first.');
    setError('');
    setSuccess('');
    try {
      await api.post(`/modules/data-entry/${cpType}`, { ...cpForm, companyId: selectedCompanyId });
      setSuccess(`${cpType === 'customers' ? 'Customer' : 'Supplier'} added.`);
      setCpForm({ name: '', trn: '', email: '', phone: '', address: '' });
      await loadSubData();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleFileExtract = async (file: File) => {
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (selectedCompanyId) fd.append('companyId', selectedCompanyId);
      const res = await api.post('/modules/data-entry/extract-upload', fd);
      setExtractResult(res.data);
      const detected = res.data.detectedFields || {};
      if (detected.trn || detected.tradeLicenseNumber) {
        setCompanyForm((prev) => ({
          ...prev,
          trn: prev.trn || detected.trn || '',
          tradeLicenseNumber: prev.tradeLicenseNumber || detected.tradeLicenseNumber || '',
          tradeLicenseExpiry: prev.tradeLicenseExpiry || detected.expiryDate || '',
          email: prev.email || detected.emails?.[0] || '',
        }));
      }
      setSuccess(`File "${file.name}" extracted using ${res.data.extractionMethod} (${res.data.aiMode}).`);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const importParsedRows = async () => {
    if (!selectedCompanyId || !extractResult?.rowsPreview?.length) {
      return setError('Select a company and upload a CSV/Excel file with rows first.');
    }
    setBusy(true);
    try {
      const res = await api.post('/modules/data-entry/import-rows', {
        companyId: selectedCompanyId,
        rows: extractResult.rowsPreview,
        sourceFileName: extractResult.fileName,
      });
      setSuccess(`Imported ${res.data.importedCount} financial records.`);
      await loadSubData();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={1}
        title="Data Entry & AI Document Extraction"
        description="Manage UAE company profiles, financial transactions, customers/suppliers, and AI-assisted file imports."
        right={
          <div className="w-72">
            <CompanySelect companies={companies} value={selectedCompanyId} onChange={setSelectedCompanyId} includeAllOption />
          </div>
        }
      />

      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {[
          { id: 'company', label: 'Companies' },
          { id: 'financial', label: 'Financial Transactions' },
          { id: 'counterparty', label: 'Customers & Suppliers' },
          { id: 'upload', label: 'Upload Excel / CSV / PDF / Image' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as typeof tab)}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition ${
              tab === t.id ? 'bg-navy-900 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'company' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <Card title={editingCompanyId ? 'Edit UAE Company' : 'Create UAE Company'} className="lg:col-span-1">
            <form onSubmit={saveCompany} className="space-y-3 text-sm">
              <input required placeholder="Company Name *" value={companyForm.name} onChange={(e) => setCompanyForm({ ...companyForm, name: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs" />
              <input placeholder="UAE TRN (15 digits starting 100...)" value={companyForm.trn} onChange={(e) => setCompanyForm({ ...companyForm, trn: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs" />
              <div className="grid grid-cols-2 gap-2">
                <input required placeholder="Trade License # *" value={companyForm.tradeLicenseNumber} onChange={(e) => setCompanyForm({ ...companyForm, tradeLicenseNumber: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300 text-xs" />
                <input type="date" title="Trade License Expiry" value={companyForm.tradeLicenseExpiry} onChange={(e) => setCompanyForm({ ...companyForm, tradeLicenseExpiry: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300 text-xs" />
              </div>
              <select value={companyForm.emirate} onChange={(e) => setCompanyForm({ ...companyForm, emirate: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs">
                {['Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'].map((em) => (
                  <option key={em}>{em}</option>
                ))}
              </select>
              <input required placeholder="Registered Address *" value={companyForm.address} onChange={(e) => setCompanyForm({ ...companyForm, address: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs" />
              <div className="grid grid-cols-2 gap-2">
                <input required type="email" placeholder="Email *" value={companyForm.email} onChange={(e) => setCompanyForm({ ...companyForm, email: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300 text-xs" />
                <input required placeholder="Phone *" value={companyForm.phone} onChange={(e) => setCompanyForm({ ...companyForm, phone: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300 text-xs" />
              </div>
              <div className="flex gap-4 text-xs">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={companyForm.vatRegistered} onChange={(e) => setCompanyForm({ ...companyForm, vatRegistered: e.target.checked })} />
                  VAT Registered
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={companyForm.ctRegistered} onChange={(e) => setCompanyForm({ ...companyForm, ctRegistered: e.target.checked })} />
                  CT Registered
                </label>
              </div>
              <div className="flex gap-2">
                <button disabled={busy} className="flex-1 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5">
                  <Plus className="w-3.5 h-3.5" /> {editingCompanyId ? 'Update Company' : 'Save Company Record'}
                </button>
                {editingCompanyId && (
                  <button type="button" onClick={resetCompanyForm} className="px-3 py-2 rounded-lg border border-slate-300 text-xs">
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </Card>

          <Card title={`Registered UAE Companies (${companies.length})`} className="lg:col-span-2">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2 px-3">Company</th>
                    <th className="py-2 px-3">TRN</th>
                    <th className="py-2 px-3">License #</th>
                    <th className="py-2 px-3">Emirate</th>
                    <th className="py-2 px-3">Verification</th>
                    <th className="py-2 px-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {companies.map((c) => (
                    <tr key={c._id} className="hover:bg-slate-50 cursor-pointer" onClick={() => setSelectedCompanyId(c._id)}>
                      <td className="py-2.5 px-3 font-semibold text-navy-900 flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5 text-teal-600" />
                        {c.name}
                      </td>
                      <td className="py-2.5 px-3 font-mono">{c.trn || '—'}</td>
                      <td className="py-2.5 px-3">{c.tradeLicenseNumber}</td>
                      <td className="py-2.5 px-3">{c.emirate}</td>
                      <td className="py-2.5 px-3">
                        <StatusBadge status={c.verificationStatus} />
                      </td>
                      <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-1.5">
                          <button type="button" onClick={() => startEditCompany(c)} className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 hover:bg-slate-100">
                            <Pencil className="w-3 h-3" /> Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setHistoryView({ title: `${c.name} Entry History`, items: c.entryHistory || [] })}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 hover:bg-slate-100"
                          >
                            <History className="w-3 h-3" /> History
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {tab === 'financial' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <Card title={editingRecordId ? 'Edit Financial Transaction' : 'Enter Financial Transaction'} className="lg:col-span-1">
            <form onSubmit={saveFinancialRecord} className="space-y-3 text-xs">
              <CompanySelect companies={companies} value={selectedCompanyId} onChange={setSelectedCompanyId} />
              <div className="grid grid-cols-2 gap-2">
                <select value={finForm.type} onChange={(e) => setFinForm({ ...finForm, type: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300">
                  <option value="income">Income</option>
                  <option value="expense">Expense</option>
                  <option value="asset">Asset</option>
                  <option value="liability">Liability</option>
                  <option value="equity">Equity</option>
                </select>
                <input required placeholder="Category" value={finForm.category} onChange={(e) => setFinForm({ ...finForm, category: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              </div>
              <input required placeholder="Description *" value={finForm.description} onChange={(e) => setFinForm({ ...finForm, description: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
              <div className="grid grid-cols-2 gap-2">
                <input placeholder="Reference / Invoice #" value={finForm.referenceNumber} onChange={(e) => setFinForm({ ...finForm, referenceNumber: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
                <input required type="date" value={finForm.transactionDate} onChange={(e) => setFinForm({ ...finForm, transactionDate: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input required type="number" step="0.01" placeholder="Amount (AED) *" value={finForm.amountAED} onChange={(e) => setFinForm({ ...finForm, amountAED: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
                <input type="number" step="0.1" placeholder="VAT %" value={finForm.vatRate} onChange={(e) => setFinForm({ ...finForm, vatRate: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              </div>
              <select value={finForm.vatCategory} onChange={(e) => setFinForm({ ...finForm, vatCategory: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300">
                <option value="standard_5">Standard Rated (5%)</option>
                <option value="zero_rated">Zero Rated (0%)</option>
                <option value="exempt">Exempt</option>
                <option value="out_of_scope">Out of Scope</option>
              </select>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={finForm.deductibleForCT} onChange={(e) => setFinForm({ ...finForm, deductibleForCT: e.target.checked })} />
                Deductible for UAE Corporate Tax
              </label>
              <div className="flex gap-2">
                <button disabled={busy} className="flex-1 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold">
                  {editingRecordId ? 'Update Financial Record' : 'Save Financial Record'}
                </button>
                {editingRecordId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingRecordId('');
                      setFinForm({ ...finForm, description: '', referenceNumber: '', amountAED: '' });
                    }}
                    className="px-3 py-2 rounded-lg border border-slate-300"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </Card>

          <Card title={`Financial Ledger (${records.length})`} className="lg:col-span-2">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2 px-3">Date</th>
                    <th className="py-2 px-3">Type</th>
                    <th className="py-2 px-3">Description</th>
                    <th className="py-2 px-3 text-right">Amount</th>
                    <th className="py-2 px-3 text-right">VAT</th>
                    <th className="py-2 px-3 text-right">Total (AED)</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {records.map((r) => (
                    <tr key={r._id}>
                      <td className="py-2 px-3">{new Date(r.transactionDate).toISOString().slice(0, 10)}</td>
                      <td className="py-2 px-3 uppercase font-semibold">{r.type}</td>
                      <td className="py-2 px-3">{r.description}</td>
                      <td className="py-2 px-3 text-right">{r.amountAED.toFixed(2)}</td>
                      <td className="py-2 px-3 text-right">{r.vatAmountAED.toFixed(2)}</td>
                      <td className="py-2 px-3 text-right font-semibold">{r.totalAmountAED.toFixed(2)}</td>
                      <td className="py-2 px-3"><StatusBadge status={r.verificationStatus} /></td>
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => startEditRecord(r)} className="px-2 py-1 rounded border border-slate-300 hover:bg-slate-100">
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setHistoryView({ title: `${r.recordNumber} History`, items: r.entryHistory || [] })}
                            className="px-2 py-1 rounded border border-slate-300 hover:bg-slate-100"
                          >
                            History
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {tab === 'counterparty' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <Card title="Add Customer or Supplier">
            <form onSubmit={createCounterparty} className="space-y-3 text-xs">
              <CompanySelect companies={companies} value={selectedCompanyId} onChange={setSelectedCompanyId} />
              <select value={cpType} onChange={(e) => setCpType(e.target.value as 'customers' | 'suppliers')} className="w-full px-3 py-2 rounded-lg border border-slate-300">
                <option value="customers">Customer</option>
                <option value="suppliers">Supplier</option>
              </select>
              <input required placeholder="Name *" value={cpForm.name} onChange={(e) => setCpForm({ ...cpForm, name: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
              <input placeholder="TRN (15 digits)" value={cpForm.trn} onChange={(e) => setCpForm({ ...cpForm, trn: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
              <input type="email" placeholder="Email" value={cpForm.email} onChange={(e) => setCpForm({ ...cpForm, email: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
              <input placeholder="Address" value={cpForm.address} onChange={(e) => setCpForm({ ...cpForm, address: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
              <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold">Save {cpType === 'customers' ? 'Customer' : 'Supplier'}</button>
            </form>
          </Card>

          <Card title="Customers & Suppliers Directory" className="lg:col-span-2">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div>
                <h3 className="font-semibold text-navy-900 mb-2">Customers ({customers.length})</h3>
                <div className="space-y-2">
                  {customers.map((c) => (
                    <div key={c._id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                      <div className="font-semibold">{c.name}</div>
                      <div className="text-slate-500">TRN: {c.trn || 'N/A'} • {c.email || ''}</div>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <h3 className="font-semibold text-navy-900 mb-2">Suppliers ({suppliers.length})</h3>
                <div className="space-y-2">
                  {suppliers.map((s) => (
                    <div key={s._id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                      <div className="font-semibold">{s.name}</div>
                      <div className="text-slate-500">TRN: {s.trn || 'N/A'} • {s.email || ''}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </Card>
        </div>
      )}

      {tab === 'upload' && (
        <Card title="Upload Excel, CSV, PDF, or Image for AI Extraction">
          <div className="space-y-4">
            <div className="max-w-sm">
              <CompanySelect companies={companies} value={selectedCompanyId} onChange={setSelectedCompanyId} />
            </div>
            <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 rounded-xl p-8 cursor-pointer hover:border-teal-600 bg-slate-50">
              <Upload className="w-8 h-8 text-teal-600 mb-2" />
              <span className="text-sm font-semibold text-navy-900">Click to upload Excel (.xlsx), CSV, PDF, or Image</span>
              <span className="text-xs text-slate-500 mt-1">OCR & AI extraction populates field suggestions automatically</span>
              <input
                type="file"
                accept=".pdf,.csv,.xlsx,.xls,.png,.jpg,.jpeg,.webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileExtract(f);
                }}
              />
            </label>

            {extractResult && (
              <div className="space-y-3 border-t border-slate-200 pt-4 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-navy-900">
                    Extracted from {extractResult.fileName} ({extractResult.extractionMethod} / {extractResult.aiMode})
                  </span>
                  {extractResult.rowsPreview.length > 0 && (
                    <button onClick={importParsedRows} className="px-3 py-1.5 rounded-lg bg-teal-600 text-white font-semibold">
                      Import {extractResult.rowsPreview.length} Rows into Ledger
                    </button>
                  )}
                </div>
                <pre className="bg-slate-900 text-teal-200 p-3 rounded-lg overflow-x-auto max-h-60">
                  {JSON.stringify({ detectedFields: extractResult.detectedFields, rowsPreview: extractResult.rowsPreview.slice(0, 5) }, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </Card>
      )}

      {historyView && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl max-w-lg w-full p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h3 className="text-sm font-bold text-navy-900">{historyView.title}</h3>
              <button type="button" onClick={() => setHistoryView(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            {historyView.items.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">No entry history recorded yet.</p>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto text-xs">
                {historyView.items.map((item, idx) => (
                  <div key={idx} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                    <div className="font-semibold text-navy-900">{item.action}</div>
                    <div className="text-slate-600">{item.summary}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {item.changedBy} • {new Date(item.changedAt).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
