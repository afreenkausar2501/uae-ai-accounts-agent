import React, { useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../../services/api';
import { useCompanies } from '../../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, ModuleHeader, PdfButton, StatusBadge } from '../../components/ui';

export const CompliancePage: React.FC = () => {
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [records, setRecords] = useState<Array<{ _id: string; complianceCode: string; companyId?: { name: string }; vatComplianceStatus: string; ctComplianceStatus: string; tradeLicenseStatus: string; overallScorePercent: number }>>([]);
  const [tasks, setTasks] = useState<Array<{ _id: string; title: string; category: string; dueDate: string; priority: string; status: string; companyId?: { name: string } }>>([]);
  const [summary, setSummary] = useState({ completed: 0, pending: 0, overdue: 0 });
  const [taskForm, setTaskForm] = useState({ title: '', category: 'VAT', dueDate: new Date().toISOString().slice(0, 10), priority: 'high' });
  const [reportId, setReportId] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    const res = await api.get('/modules/compliance', { params: companyId ? { companyId } : undefined });
    setRecords(res.data.records);
    setTasks(res.data.tasks);
    setSummary(res.data.summary);
  };

  useEffect(() => {
    load().catch(() => {});
  }, [companyId]);

  const createComplianceRecord = async () => {
    if (!companyId) return setError('Select a company first.');
    try {
      await api.post('/modules/compliance/records', { companyId });
      setSuccess('Company compliance checklist created.');
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const createTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyId) return setError('Select a company first.');
    try {
      await api.post('/modules/compliance/tasks', { ...taskForm, companyId });
      setSuccess('Compliance task scheduled.');
      setTaskForm({ ...taskForm, title: '' });
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const completeTask = async (id: string) => {
    await api.patch(`/modules/compliance/tasks/${id}/status`, { status: 'completed' });
    await load();
  };

  const generateReport = async () => {
    if (!companyId) return setError('Select a company first.');
    const res = await api.post(`/modules/compliance/report/${companyId}`);
    setReportId(res.data.reportDocumentId);
    setSuccess('Compliance report generated.');
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        moduleNumber={11}
        title="Creating Compliance & Calendars"
        description="Track company-wise VAT, Corporate Tax, and Trade License compliance deadlines, checklists, and overdue tasks."
        right={
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-60">
              <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} includeAllOption />
            </div>
            <button onClick={createComplianceRecord} className="px-3 py-2 rounded-lg bg-navy-900 text-white text-xs font-semibold">
              Init Checklist
            </button>
            <button onClick={generateReport} className="px-3 py-2 rounded-lg bg-teal-600 text-white text-xs font-semibold">
              Compliance PDF
            </button>
            {reportId && <PdfButton documentId={reportId} label="Download" />}
          </div>
        }
      />

      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {success && <AlertBanner type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-3 gap-3 text-xs">
        <div className="p-4 rounded-xl bg-teal-50 border border-teal-200 text-teal-800"><div className="text-2xl font-bold">{summary.completed}</div>Completed Tasks</div>
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800"><div className="text-2xl font-bold">{summary.pending}</div>Pending Tasks</div>
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800"><div className="text-2xl font-bold">{summary.overdue}</div>Overdue Tasks</div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Add Compliance Deadline Task">
          <form onSubmit={createTask} className="space-y-3 text-xs">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
            <input required placeholder="Task Title *" value={taskForm.title} onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300" />
            <select value={taskForm.category} onChange={(e) => setTaskForm({ ...taskForm, category: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300">
              <option value="VAT">VAT</option>
              <option value="CorporateTax">Corporate Tax</option>
              <option value="TradeLicense">Trade License</option>
              <option value="Audit">Audit</option>
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input type="date" value={taskForm.dueDate} onChange={(e) => setTaskForm({ ...taskForm, dueDate: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300" />
              <select value={taskForm.priority} onChange={(e) => setTaskForm({ ...taskForm, priority: e.target.value })} className="px-3 py-2 rounded-lg border border-slate-300">
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <button className="w-full py-2 rounded-lg bg-teal-600 text-white font-semibold">Schedule Compliance Task</button>
          </form>
        </Card>

        <Card title="Compliance Calendar & Company Records" className="lg:col-span-2">
          <div className="space-y-3 text-xs">
            {tasks.map((t) => (
              <div key={t._id} className="p-3 rounded-lg border border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-navy-900">{t.title}</div>
                  <div className="text-slate-500">
                    {t.companyId?.name || ''} • {t.category} • Due: {new Date(t.dueDate).toISOString().slice(0, 10)} • Priority: {t.priority}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={t.status} />
                  {t.status !== 'completed' && (
                    <button onClick={() => completeTask(t._id)} className="px-2.5 py-1 rounded bg-teal-600 text-white">Complete</button>
                  )}
                </div>
              </div>
            ))}
            {records.length > 0 && (
              <div className="pt-3 border-t border-slate-200 space-y-2">
                <div className="font-semibold text-navy-900">Company Compliance Checklists</div>
                {records.map((r) => (
                  <div key={r._id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 flex justify-between">
                    <span>{r.companyId?.name || r.complianceCode}</span>
                    <span>Score: <strong>{r.overallScorePercent}%</strong></span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
};
