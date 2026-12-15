import React, { useEffect, useState } from 'react';
import { Upload, GitCompare, Link2 } from 'lucide-react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { FinancialRecord } from '../../types';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const BankReconciliationPage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [statements, setStatements] = useState<Array<{ _id: string; companyId?: string | { _id: string }; bankName: string; accountNumber: string; transactionCount: number; status: string; closingBalanceAED: number }>>([]);
  const [reconciliations, setReconciliations] = useState<Array<{ _id: string; reconciliationNumber: string; matchedCount: number; unmatchedCount: number; duplicateCount: number; mismatchCount: number; varianceAED: number; status: string; reportDocumentId?: string }>>([]);
  const [selectedStatementId, setSelectedStatementId] = useState('');
  const [transactions, setTransactions] = useState<Array<{ _id: string; transactionDate: string; description: string; direction: string; amountAED: number; matchStatus: string; mismatchReason?: string; matchedFinancialRecordId?: { recordNumber: string; description: string } }>>([]);
  const [ledgerRecords, setLedgerRecords] = useState<FinancialRecord[]>([]);
  const [manualMatchMap, setManualMatchMap] = useState<Record<string, string>>({});
  const [bankForm, setBankForm] = useState({ bankName: 'Emirates NBD', accountNumber: '', closingBalanceAED: '0' });
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const [stRes, recRes, finRes] = await Promise.all([
      api.get('/modules/bank-reconciliation/statements', { params: companyId ? { companyId } : undefined }),
      api.get('/modules/bank-reconciliation/reconciliations', { params: companyId ? { companyId } : undefined }),
      api.get('/modules/data-entry/financial-records', { params: companyId ? { companyId } : undefined }),
    ]);
    setStatements(stRes.data.statements);
    setReconciliations(recRes.data.reconciliations);
    setLedgerRecords(finRes.data.records);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const loadTransactions = async (stmtId: string) => {
    setSelectedStatementId(stmtId);
    const res = await api.get(`/modules/bank-reconciliation/statements/${stmtId}/transactions`);
    setTransactions(res.data.transactions);
  };

  const uploadStatement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId || !file) return setError('Select a company and a bank statement file (CSV, Excel, PDF, or image).');
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('companyId', companyId);
      fd.append('bankName', bankForm.bankName);
      fd.append('accountNumber', bankForm.accountNumber);
      fd.append('closingBalanceAED', bankForm.closingBalanceAED);
      fd.append('file', file);
      const res = await api.post('/modules/bank-reconciliation/statements/upload', fd);
      setSuccess(`Uploaded statement with ${res.data.transactionCount} extracted transactions.`);
      setFile(null);
      await load();
      await loadTransactions(res.data.statement._id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const runReconcile = async (stmtId: string) => {
    setError('');
    setBusy(true);
    try {
      const res = await api.post(`/modules/bank-reconciliation/reconcile/${stmtId}`);
      setSuccess(`Reconciliation ${res.data.reconciliation.reconciliationNumber} generated.`);
      await load();
      await loadTransactions(stmtId);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const requestApproval = async (recId: string) => {
    try {
      await api.post(`/modules/bank-reconciliation/${recId}/request-approval`);
      setSuccess('Reconciliation submitted for Admin approval.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleManualMatch = async (bankTransactionId: string) => {
    const financialRecordId = manualMatchMap[bankTransactionId];
    if (!financialRecordId) return setError('Select a ledger record to match.');
    setError('');
    try {
      await api.post('/modules/bank-reconciliation/manual-match', { bankTransactionId, financialRecordId });
      setSuccess('Bank transaction manually matched to accounting record.');
      if (selectedStatementId) await loadTransactions(selectedStatementId);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={3}
        title="Bank Reconciliation"
        description="Upload bank statements (PDF, CSV, Excel), auto-match against accounting records, detect duplicates/mismatches, and approve."
        right={
          <div className="w-72">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} includeAllOption />
          </div>
        }
      />

      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Upload Bank Statement" className="lg:col-span-1">
          <form onSubmit={uploadStatement} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <input required placeholder="Bank Name (e.g., Emirates NBD, ADCB)" value={bankForm.bankName} onChange={(e) => setBankForm({ ...bankForm, bankName: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input required placeholder="Account Number *" value={bankForm.accountNumber} onChange={(e) => setBankForm({ ...bankForm, accountNumber: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="number" step="0.01" placeholder="Closing Balance (AED)" value={bankForm.closingBalanceAED} onChange={(e) => setBankForm({ ...bankForm, closingBalanceAED: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <input type="file" accept=".csv,.xlsx,.xls,.pdf,.png,.jpg,.jpeg" onChange={(e) => setFile(e.target.files?.[0] || null)} className="w-full text-xs" />
            <button disabled={busy} className="w-full py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold flex items-center justify-center gap-1.5">
              <Upload className="w-3.5 h-3.5" /> Upload & Extract Transactions
            </button>
          </form>
        </Card>

        <Card title="Uploaded Statements & Reconciliations" className="lg:col-span-2">
          <div className="space-y-4">
            <div className="space-y-2">
              {statements.map((st) => (
                <div key={st._id} className="p-3 rounded-lg border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-navy-900">{st.bankName} — {st.accountNumber}</div>
                    <div className="text-slate-500">{st.transactionCount} transactions • Closing: {st.closingBalanceAED.toFixed(2)} AED</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={st.status} />
                    <button onClick={() => loadTransactions(st._id)} className="px-2.5 py-1 rounded border border-slate-300 hover:bg-slate-50">View Txns</button>
                    <button onClick={() => runReconcile(st._id)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-navy-900 text-white font-semibold">
                      <GitCompare className="w-3.5 h-3.5" /> Reconcile
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {reconciliations.length > 0 && (
              <div className="pt-3 border-t border-slate-200 space-y-2">
                <div className="text-xs font-semibold text-navy-900">Reconciliation Reports</div>
                {reconciliations.map((rec) => (
                  <div key={rec._id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-bold text-navy-900">{rec.reconciliationNumber}</span> • Matched: {rec.matchedCount} | Unmatched: {rec.unmatchedCount} | Variance: {rec.varianceAED.toFixed(2)} AED
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={rec.status} />
                      <PdfButton documentId={rec.reportDocumentId} label="PDF Report" />
                      {rec.status === 'draft' && (
                        <button onClick={() => requestApproval(rec._id)} className="px-2.5 py-1 rounded bg-teal-600 text-white font-semibold">
                          Submit for Approval
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      </div>

      {selectedStatementId && (
        <Card title={`Statement Transactions (${transactions.length})`}>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Description</th>
                  <th className="py-2 px-3">Direction</th>
                  <th className="py-2 px-3 text-right">Amount (AED)</th>
                  <th className="py-2 px-3">Match Status</th>
                  <th className="py-2 px-3">Notes / Manual Match</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transactions.map((tx) => (
                  <tr key={tx._id}>
                    <td className="py-2 px-3">{new Date(tx.transactionDate).toISOString().slice(0, 10)}</td>
                    <td className="py-2 px-3">{tx.description}</td>
                    <td className="py-2 px-3 uppercase font-semibold">{tx.direction}</td>
                    <td className="py-2 px-3 text-right font-mono">{tx.amountAED.toFixed(2)}</td>
                    <td className="py-2 px-3"><StatusBadge status={tx.matchStatus} /></td>
                    <td className="py-2 px-3 text-slate-500">
                      {tx.matchedFinancialRecordId ? (
                        <span className="text-teal-700 font-medium">
                          Matched: {tx.matchedFinancialRecordId.recordNumber} ({tx.matchedFinancialRecordId.description})
                        </span>
                      ) : (
                        <div className="space-y-1">
                          {tx.mismatchReason && <div>{tx.mismatchReason}</div>}
                          {['unmatched', 'mismatch'].includes(tx.matchStatus) && ledgerRecords.length > 0 && (
                            <div className="flex items-center gap-1.5">
                              <select
                                value={manualMatchMap[tx._id] || ''}
                                onChange={(e) => setManualMatchMap((m) => ({ ...m, [tx._id]: e.target.value }))}
                                className="px-2 py-1 rounded border border-slate-300 text-[11px] max-w-[200px]"
                              >
                                <option value="">Select ledger entry...</option>
                                {ledgerRecords.map((lr) => (
                                  <option key={lr._id} value={lr._id}>
                                    {lr.recordNumber} • {lr.description} ({lr.totalAmountAED.toFixed(2)} AED)
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => handleManualMatch(tx._id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-teal-600 text-white text-[11px] font-medium"
                              >
                                <Link2 className="w-3 h-3" /> Match
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
};
