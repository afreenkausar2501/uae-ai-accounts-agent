import React, { useEffect, useState } from 'react';
import { HardDriveDownload, ShieldCheck } from 'lucide-react';
import { api, extractErrorMessage } from '../services/api';
import { AlertBanner, Card, LoadingSpinner } from '../components/ui';

export const AuditBackupPage: React.FC = () => {
  const [logs, setLogs] = useState<Array<{ _id: string; actorEmail: string; module: string; action: string; entityType: string; createdAt: string }>>([]);
  const [backups, setBackups] = useState<Array<{ fileName: string; createdAt: string; sizeBytes: number }>>([]);
  const [taxRules, setTaxRules] = useState<{ currentVersion: string; versions: Record<string, unknown> } | null>(null);
  const [supaStatus, setSupaStatus] = useState<{ configured: boolean; storageDriver: string; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const [logsRes, backupsRes, rulesRes, supaRes] = await Promise.all([
        api.get('/system/audit-logs'),
        api.get('/system/backups'),
        api.get('/system/tax-rules'),
        api.get('/system/supabase-status'),
      ]);
      setLogs(logsRes.data.logs);
      setBackups(backupsRes.data.backups);
      setTaxRules(rulesRes.data);
      setSupaStatus(supaRes.data.supabase);
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const triggerBackup = async () => {
    setErr('');
    setMsg('');
    try {
      const res = await api.post('/system/backups');
      setMsg(`Database backup created: ${res.data.backup.fileName}`);
      await load();
    } catch (e) {
      setErr(extractErrorMessage(e));
    }
  };

  if (loading) return <LoadingSpinner />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-navy-900 flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-teal-600" />
            Audit Logs, Versioned UAE Tax Rules & Backups
          </h1>
          <p className="text-sm text-slate-500">Traceability, regulatory rule versions, and full Supabase PostgreSQL JSON snapshot backups.</p>
        </div>
        <button
          onClick={triggerBackup}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold"
        >
          <HardDriveDownload className="w-4 h-4 text-teal-300" />
          Create Database Backup Now
        </button>
      </div>

      {supaStatus && (
        <AlertBanner
          type={supaStatus.configured ? 'success' : 'info'}
          message={`Database: Supabase PostgreSQL (${supaStatus.configured ? 'Configured' : 'Unconfigured'}) • Storage Driver: ${supaStatus.storageDriver} — ${supaStatus.message}`}
        />
      )}
      {err && <AlertBanner type="error" message={err} onDismiss={() => setErr('')} />}
      {msg && <AlertBanner type="success" message={msg} onDismiss={() => setMsg('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card title={`Active UAE Tax Rules (${taxRules?.currentVersion || ''})`} subtitle="Configurable & versioned FTA regulatory parameters">
          <pre className="text-xs bg-slate-50 p-3 rounded-lg border border-slate-200 overflow-x-auto max-h-64">
            {JSON.stringify(taxRules?.versions, null, 2)}
          </pre>
        </Card>

        <Card title="Database Backups" subtitle="Stored securely in server/storage/backups">
          {backups.length === 0 ? (
            <p className="text-xs text-slate-500">No backups created yet.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {backups.map((b) => (
                <div key={b.fileName} className="flex items-center justify-between text-xs p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                  <span className="font-medium text-navy-900 truncate">{b.fileName}</span>
                  <span className="text-slate-500 shrink-0">{(b.sizeBytes / 1024).toFixed(1)} KB</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card title="Immutable Audit Trail" subtitle="Latest 150 system & administrator actions">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3">Timestamp</th>
                <th className="py-2.5 px-3">Actor</th>
                <th className="py-2.5 px-3">Module</th>
                <th className="py-2.5 px-3">Action</th>
                <th className="py-2.5 px-3">Entity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.map((l) => (
                <tr key={l._id}>
                  <td className="py-2 px-3 text-slate-500">{new Date(l.createdAt).toLocaleString()}</td>
                  <td className="py-2 px-3 font-medium text-navy-900">{l.actorEmail}</td>
                  <td className="py-2 px-3">{l.module}</td>
                  <td className="py-2 px-3 font-semibold text-teal-700">{l.action}</td>
                  <td className="py-2 px-3">{l.entityType}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
};
