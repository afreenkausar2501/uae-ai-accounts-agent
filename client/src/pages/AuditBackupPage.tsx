import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  Eye,
  FileCode2,
  HardDrive,
  HardDriveDownload,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { api, extractErrorMessage, openProtectedFile } from '../services/api';
import { AlertBanner, Card, LoadingSpinner } from '../components/ui';

interface InfrastructureStatus {
  configured: boolean;
  storageDriver: 'supabase' | 'local';
  message: string;
  database: {
    provider: string;
    connected: boolean;
    status: 'Connected' | 'Disconnected';
    error?: string;
  };
  backupStorage: {
    configured: boolean;
    verified: boolean;
    provider: string;
    bucket: string;
    isPrivate: boolean;
    status: 'Connected' | 'Disconnected' | 'Verification Required';
    message: string;
    error?: string;
  };
}

interface BackupRecord {
  id: string;
  backupCode: string;
  fileName: string;
  sizeBytes: number;
  checksumSha256: string;
  backupStatus: 'uploading' | 'completed' | 'failed' | 'verified' | 'verification_failed';
  databaseProvider: string;
  storageProvider: string;
  storageBucket: string;
  storagePath: string;
  backupVersion: string;
  collectionsExported: number;
  totalRows: number;
  tableCounts: Record<string, number>;
  createdByEmail: string;
  verifiedAt?: string | null;
  lastRestoredAt?: string | null;
  notes?: string | null;
  storageObjectPresent?: boolean;
  createdAt: string;
}

interface BackupIntegrityReport {
  backupId: string;
  fileName: string;
  fileExists: boolean;
  checksumValid: boolean;
  expectedChecksum: string;
  actualChecksum: string;
  jsonValid: boolean;
  versionValid: boolean;
  backupVersion: string;
  schemaValid: boolean;
  missingTables: string[];
  tableCounts: Record<string, number>;
  totalRows: number;
  verifiedAt: string;
  errors: string[];
}

interface RestorePreviewReport {
  backup: BackupRecord;
  integrity: BackupIntegrityReport;
  tableComparison: Array<{ table: string; backupRows: number; currentRows: number }>;
  canRestore: boolean;
  requiredConfirmPhrase: string;
}

interface TaxRuleVersionRecord {
  id: string;
  version: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  currency: 'AED';
  rulesPayload: Record<string, any>;
  officialSourceReference: string;
  approvalStatus: 'draft' | 'in_review' | 'approved' | 'active' | 'archived' | 'rejected';
  isActive: boolean;
  changeSummary: string | null;
  createdByEmail: string;
  approvedByEmail: string | null;
  approvedAt: string | null;
  activatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AuditLogEntry {
  _id: string;
  id: string;
  actorId?: string | null;
  actorEmail: string;
  module: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  status: string;
  requestId?: string | null;
  ipAddress?: string | null;
  details?: Record<string, unknown> | null;
  previousValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  createdAt: string;
}

const StatusPill: React.FC<{ status: string }> = ({ status }) => {
  const norm = status.toLowerCase();
  let cls = 'bg-slate-100 text-slate-700 border-slate-200';
  if (norm === 'connected' || norm === 'completed' || norm === 'verified' || norm === 'active' || norm === 'approved' || norm === 'success') {
    cls = 'bg-teal-50 text-teal-700 border-teal-200';
  } else if (norm === 'uploading' || norm === 'draft' || norm === 'in_review' || norm === 'verification required') {
    cls = 'bg-amber-50 text-amber-800 border-amber-200';
  } else if (norm === 'disconnected' || norm === 'failed' || norm === 'verification_failed' || norm === 'rejected' || norm === 'blocked' || norm === 'failure') {
    cls = 'bg-rose-50 text-rose-700 border-rose-200';
  }
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border capitalize ${cls}`}>
      {status.replace(/_/g, ' ')}
    </span>
  );
};

export const AuditBackupPage: React.FC = () => {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [currentVersion, setCurrentVersion] = useState('');
  const [ruleVersions, setRuleVersions] = useState<TaxRuleVersionRecord[]>([]);
  const [supaStatus, setSupaStatus] = useState<InfrastructureStatus | null>(null);

  const [loading, setLoading] = useState(true);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [busyBackupId, setBusyBackupId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // Backup Inspection & Restore modal state
  const [selectedBackup, setSelectedBackup] = useState<BackupRecord | null>(null);
  const [integrityReport, setIntegrityReport] = useState<BackupIntegrityReport | null>(null);
  const [restorePreview, setRestorePreview] = useState<RestorePreviewReport | null>(null);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [confirmFileName, setConfirmFileName] = useState('');
  const [restoring, setRestoring] = useState(false);

  // Tax rule editor state
  const [selectedRuleId, setSelectedRuleId] = useState<string>('');
  const [showNewDraftForm, setShowNewDraftForm] = useState(false);
  const [draftVersionCode, setDraftVersionCode] = useState('UAE-TAX-2026.1');
  const [draftEffectiveFrom, setDraftEffectiveFrom] = useState('2026-01-01');
  const [draftEffectiveUntil, setDraftEffectiveUntil] = useState('');
  const [draftSourceRef, setDraftSourceRef] = useState('');
  const [draftChangeSummary, setDraftChangeSummary] = useState('');
  const [ruleJsonText, setRuleJsonText] = useState('');
  const [jsonSyntaxError, setJsonSyntaxError] = useState('');
  const [savingRule, setSavingRule] = useState(false);

  // Audit filters
  const [auditSearch, setAuditSearch] = useState('');
  const [auditModuleFilter, setAuditModuleFilter] = useState('');
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);

  const load = async (preserveRuleSelection = true) => {
    setLoading(true);
    try {
      const [logsRes, backupsRes, rulesRes, supaRes] = await Promise.all([
        api.get('/system/audit-logs'),
        api.get('/system/backups'),
        api.get('/system/tax-rules'),
        api.get('/system/supabase-status'),
      ]);
      setLogs(logsRes.data.logs || []);
      setBackups(backupsRes.data.backups || []);
      setCurrentVersion(rulesRes.data.currentVersion || '');
      const records: TaxRuleVersionRecord[] = rulesRes.data.versionRecords || [];
      setRuleVersions(records);
      setSupaStatus(supaRes.data.supabase || null);

      const initialRule =
        (preserveRuleSelection && records.find((r) => r.id === selectedRuleId)) ||
        records.find((r) => r.isActive) ||
        records[0];
      if (initialRule) {
        setSelectedRuleId(initialRule.id);
        setRuleJsonText(JSON.stringify(initialRule.rulesPayload, null, 2));
        setJsonSyntaxError('');
      }
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(false);
  }, []);

  const selectedRule = useMemo(
    () => ruleVersions.find((r) => r.id === selectedRuleId) || null,
    [ruleVersions, selectedRuleId]
  );

  const handleSelectRule = (rule: TaxRuleVersionRecord) => {
    setShowNewDraftForm(false);
    setSelectedRuleId(rule.id);
    setRuleJsonText(JSON.stringify(rule.rulesPayload, null, 2));
    setDraftEffectiveFrom(rule.effectiveFrom);
    setDraftEffectiveUntil(rule.effectiveUntil || '');
    setDraftSourceRef(rule.officialSourceReference);
    setDraftChangeSummary(rule.changeSummary || '');
    setJsonSyntaxError('');
  };

  const handleJsonEditorChange = (value: string) => {
    setRuleJsonText(value);
    try {
      JSON.parse(value);
      setJsonSyntaxError('');
    } catch (parseErr) {
      setJsonSyntaxError(parseErr instanceof Error ? parseErr.message : 'Invalid JSON syntax');
    }
  };

  const triggerBackup = async () => {
    if (creatingBackup) return;
    setErr('');
    setMsg('');
    setCreatingBackup(true);
    try {
      const res = await api.post('/system/backups');
      const created: BackupRecord = res.data.backup;
      setMsg(
        `Backup "${created.fileName}" uploaded to Supabase Storage (${created.storageBucket}), SHA-256 verified, and recorded.`
      );
      await load();
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setCreatingBackup(false);
    }
  };

  const verifyBackup = async (backup: BackupRecord) => {
    setErr('');
    setMsg('');
    setBusyBackupId(backup.id);
    try {
      const res = await api.post(`/system/backups/${backup.id}/verify`);
      setSelectedBackup(res.data.backup);
      setIntegrityReport(res.data.integrity);
      setRestorePreview(null);
      const valid = res.data.integrity.checksumValid && res.data.integrity.schemaValid;
      if (valid) {
        setMsg(`Backup "${backup.fileName}" passed integrity, SHA-256 checksum, JSON & schema checks.`);
      } else {
        setErr(`Backup verification issues: ${(res.data.integrity.errors || []).join('; ')}`);
      }
      await load();
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setBusyBackupId(null);
    }
  };

  const downloadBackup = async (backup: BackupRecord) => {
    setErr('');
    setMsg('');
    setBusyBackupId(backup.id);
    try {
      const res = await api.get(`/system/backups/${backup.id}/download`);
      const signedUrl: string | null = res.data.signedUrl || null;
      if (signedUrl && !signedUrl.includes('signed.local.test')) {
        window.open(signedUrl, '_blank', 'noopener,noreferrer');
      } else {
        await openProtectedFile(`/system/backups/${backup.id}/download?stream=1`, backup.fileName);
      }
      setMsg(`Authorized download initiated for ${backup.fileName}.`);
      await load();
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setBusyBackupId(null);
    }
  };

  const openRestorePreview = async (backup: BackupRecord) => {
    setErr('');
    setMsg('');
    setBusyBackupId(backup.id);
    try {
      const res = await api.post(`/system/backups/${backup.id}/restore-preview`);
      setRestorePreview(res.data.preview);
      setSelectedBackup(res.data.preview.backup);
      setIntegrityReport(res.data.preview.integrity);
      setConfirmPhrase('');
      setConfirmFileName('');
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setBusyBackupId(null);
    }
  };

  const executeRestore = async () => {
    if (!restorePreview || restoring) return;
    setErr('');
    setMsg('');
    setRestoring(true);
    try {
      const res = await api.post(`/system/backups/${restorePreview.backup.id}/restore`, {
        confirmPhrase,
        confirmFileName,
      });
      setMsg(
        `Restore completed safely. Pre-restore backup "${res.data.preRestoreBackup.fileName}" was stored in Supabase Storage before restoring "${restorePreview.backup.fileName}".`
      );
      setRestorePreview(null);
      await load();
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setRestoring(false);
    }
  };

  const startNewDraftFromSelected = () => {
    const base = selectedRule || ruleVersions[0];
    setShowNewDraftForm(true);
    setDraftVersionCode(`UAE-TAX-${new Date().getFullYear()}.draft`);
    setDraftEffectiveFrom(new Date().toISOString().slice(0, 10));
    setDraftEffectiveUntil('');
    setDraftSourceRef(base?.officialSourceReference || '');
    setDraftChangeSummary('Draft regulatory parameter update for administrator review.');
    if (base) {
      setRuleJsonText(JSON.stringify(base.rulesPayload, null, 2));
      setJsonSyntaxError('');
    }
  };

  const createDraftRule = async () => {
    if (jsonSyntaxError || savingRule) return;
    setErr('');
    setMsg('');
    setSavingRule(true);
    try {
      const parsedPayload = JSON.parse(ruleJsonText);
      const res = await api.post('/system/tax-rules', {
        version: draftVersionCode.trim(),
        effectiveFrom: draftEffectiveFrom,
        effectiveUntil: draftEffectiveUntil ? draftEffectiveUntil : null,
        officialSourceReference: draftSourceRef,
        changeSummary: draftChangeSummary,
        rulesPayload: parsedPayload,
      });
      setShowNewDraftForm(false);
      setSelectedRuleId(res.data.ruleVersion.id);
      setMsg(`Created draft tax rule "${res.data.ruleVersion.version}". Review and approve before activating.`);
      await load();
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setSavingRule(false);
    }
  };

  const saveDraftEdits = async () => {
    if (!selectedRule || jsonSyntaxError || savingRule) return;
    setErr('');
    setMsg('');
    setSavingRule(true);
    try {
      const parsedPayload = JSON.parse(ruleJsonText);
      const res = await api.put(`/system/tax-rules/${selectedRule.id}`, {
        effectiveFrom: draftEffectiveFrom || selectedRule.effectiveFrom,
        effectiveUntil: draftEffectiveUntil ? draftEffectiveUntil : null,
        officialSourceReference: draftSourceRef || selectedRule.officialSourceReference,
        changeSummary: draftChangeSummary,
        rulesPayload: parsedPayload,
      });
      setMsg(`Updated draft tax rule "${res.data.ruleVersion.version}".`);
      await load();
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setSavingRule(false);
    }
  };

  const runRuleWorkflowAction = async (rule: TaxRuleVersionRecord, action: 'submit-review' | 'approve' | 'reject' | 'activate') => {
    setErr('');
    setMsg('');
    setSavingRule(true);
    try {
      const res = await api.post(`/system/tax-rules/${rule.id}/${action}`);
      const updated: TaxRuleVersionRecord = res.data.ruleVersion;
      setMsg(`Tax rule "${updated.version}" status updated to "${updated.approvalStatus}".`);
      await load();
    } catch (e) {
      setErr(extractErrorMessage(e));
    } finally {
      setSavingRule(false);
    }
  };

  const filteredLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return logs.filter((l) => {
      if (auditModuleFilter && l.module !== auditModuleFilter) return false;
      if (!q) return true;
      return (
        l.actorEmail.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q) ||
        l.module.toLowerCase().includes(q) ||
        (l.entityId || '').toLowerCase().includes(q) ||
        (l.requestId || '').toLowerCase().includes(q)
      );
    });
  }, [logs, auditModuleFilter, auditSearch]);

  const distinctModules = useMemo(() => Array.from(new Set(logs.map((l) => l.module))).sort(), [logs]);

  if (loading) return <LoadingSpinner />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-navy-900 flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-teal-600" />
            Audit Logs, Versioned UAE Tax Rules & Backups
          </h1>
          <p className="text-sm text-slate-500">
            Immutable Supabase audit trail, governed UAE tax rule versions, and verified Supabase Storage backups.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => load()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh Status
          </button>
          <button
            onClick={triggerBackup}
            disabled={creatingBackup}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-60 text-white text-xs font-semibold"
          >
            <HardDriveDownload className="w-4 h-4 text-teal-300" />
            {creatingBackup ? 'Uploading & Verifying Backup...' : 'Create Database Backup Now'}
          </button>
        </div>
      </div>

      {/* Infrastructure & Storage Verification Cards */}
      {supaStatus && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-start justify-between gap-3 shadow-sm">
            <div className="flex items-start gap-3">
              <Database className="w-5 h-5 text-navy-800 mt-0.5 shrink-0" />
              <div>
                <p className="text-xs font-semibold text-navy-900">Primary Database: Supabase PostgreSQL</p>
                <p className="text-xs text-slate-500 mt-0.5">
                  {supaStatus.database.connected ? supaStatus.message : supaStatus.database.error || supaStatus.message}
                </p>
              </div>
            </div>
            <StatusPill status={supaStatus.database.status} />
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-start justify-between gap-3 shadow-sm">
            <div className="flex items-start gap-3">
              <HardDrive className="w-5 h-5 text-teal-600 mt-0.5 shrink-0" />
              <div>
                <p className="text-xs font-semibold text-navy-900">
                  Backup Storage: {supaStatus.backupStorage.verified ? 'Supabase Storage' : 'Unverified'} (
                  {supaStatus.backupStorage.bucket} • {supaStatus.backupStorage.isPrivate ? 'Private' : 'Check Privacy'})
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  {supaStatus.backupStorage.error || supaStatus.backupStorage.message} • Doc Driver: {supaStatus.storageDriver}
                </p>
              </div>
            </div>
            <StatusPill status={supaStatus.backupStorage.status} />
          </div>
        </div>
      )}

      {creatingBackup && (
        <AlertBanner
          type="info"
          message="Uploading snapshot JSON to private Supabase Storage bucket (database-backups) and verifying SHA-256 checksum..."
        />
      )}
      {err && <AlertBanner type="error" message={err} onDismiss={() => setErr('')} />}
      {msg && <AlertBanner type="success" message={msg} onDismiss={() => setMsg('')} />}

      {/* Restore Preview Modal / Panel */}
      {restorePreview && (
        <Card
          title={`Safe Restore Preview: ${restorePreview.backup.fileName}`}
          subtitle="Pre-restore checks, table row comparison, and mandatory admin confirmation"
          className="border-amber-300 bg-amber-50/30"
          action={
            <button
              onClick={() => setRestorePreview(null)}
              className="text-xs font-semibold text-slate-600 hover:text-navy-900 underline"
            >
              Close Preview
            </button>
          }
        >
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-2.5 bg-white rounded-lg border border-slate-200">
                <span className="text-slate-500 block">Backup File</span>
                <span className="font-semibold text-navy-900">{restorePreview.integrity.fileExists ? 'Found' : 'Missing'}</span>
              </div>
              <div className="p-2.5 bg-white rounded-lg border border-slate-200">
                <span className="text-slate-500 block">SHA-256 Checksum</span>
                <span className={`font-semibold ${restorePreview.integrity.checksumValid ? 'text-teal-700' : 'text-rose-700'}`}>
                  {restorePreview.integrity.checksumValid ? 'Valid Match' : 'Mismatch'}
                </span>
              </div>
              <div className="p-2.5 bg-white rounded-lg border border-slate-200">
                <span className="text-slate-500 block">JSON & Version</span>
                <span className="font-semibold text-navy-900">
                  {restorePreview.integrity.jsonValid && restorePreview.integrity.versionValid
                    ? `Valid (${restorePreview.integrity.backupVersion})`
                    : 'Invalid'}
                </span>
              </div>
              <div className="p-2.5 bg-white rounded-lg border border-slate-200">
                <span className="text-slate-500 block">Required Schema</span>
                <span className="font-semibold text-navy-900">
                  {restorePreview.integrity.schemaValid ? 'All Present' : 'Missing Tables'}
                </span>
              </div>
            </div>

            {restorePreview.integrity.errors.length > 0 && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-800">
                {restorePreview.integrity.errors.join(' • ')}
              </div>
            )}

            <div className="max-h-44 overflow-y-auto bg-white rounded-lg border border-slate-200">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">Table</th>
                    <th className="py-2 px-3">Snapshot Rows</th>
                    <th className="py-2 px-3">Current Live Rows</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {restorePreview.tableComparison
                    .filter((t) => t.backupRows > 0 || t.currentRows > 0)
                    .map((t) => (
                      <tr key={t.table}>
                        <td className="py-1.5 px-3 font-mono text-navy-900">{t.table}</td>
                        <td className="py-1.5 px-3 font-semibold text-teal-700">{t.backupRows}</td>
                        <td className="py-1.5 px-3 text-slate-600">{t.currentRows}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2 text-amber-900">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                An automatic verified <strong>pre-restore safety backup</strong> will be uploaded to Supabase Storage before any data changes. Audit logs remain strictly append-only.
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Type exact phrase: <span className="font-mono text-navy-900">CONFIRM RESTORE</span>
                </label>
                <input
                  type="text"
                  value={confirmPhrase}
                  onChange={(e) => setConfirmPhrase(e.target.value)}
                  placeholder="CONFIRM RESTORE"
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Confirm exact backup file name: <span className="font-mono text-navy-900">{restorePreview.backup.fileName}</span>
                </label>
                <input
                  type="text"
                  value={confirmFileName}
                  onChange={(e) => setConfirmFileName(e.target.value)}
                  placeholder={restorePreview.backup.fileName}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                onClick={() => setRestorePreview(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={executeRestore}
                disabled={
                  restoring ||
                  !restorePreview.canRestore ||
                  confirmPhrase.trim() !== 'CONFIRM RESTORE' ||
                  confirmFileName.trim() !== restorePreview.backup.fileName
                }
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white font-semibold"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {restoring ? 'Restoring Snapshot...' : 'Create Safety Backup & Execute Restore'}
              </button>
            </div>
          </div>
        </Card>
      )}

      {/* Backup Integrity / Details Inspector */}
      {selectedBackup && integrityReport && !restorePreview && (
        <Card
          title={`Backup Details: ${selectedBackup.fileName}`}
          subtitle={`Backup Code: ${selectedBackup.backupCode} • Checksum: ${selectedBackup.checksumSha256}`}
          action={
            <button
              onClick={() => {
                setSelectedBackup(null);
                setIntegrityReport(null);
              }}
              className="text-xs font-semibold text-slate-600 underline"
            >
              Close Details
            </button>
          }
        >
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs mb-3">
            <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
              <span className="text-slate-500 block">Storage Bucket</span>
              <span className="font-semibold text-navy-900">{selectedBackup.storageBucket} (Private)</span>
            </div>
            <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
              <span className="text-slate-500 block">Backup Version</span>
              <span className="font-semibold text-navy-900">{integrityReport.backupVersion}</span>
            </div>
            <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
              <span className="text-slate-500 block">Integrity Check</span>
              <span className={`font-semibold ${integrityReport.checksumValid ? 'text-teal-700' : 'text-rose-700'}`}>
                {integrityReport.checksumValid ? 'SHA-256 Verified' : 'Failed'}
              </span>
            </div>
            <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
              <span className="text-slate-500 block">Rows Exported</span>
              <span className="font-semibold text-navy-900">{integrityReport.totalRows}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {Object.entries(integrityReport.tableCounts)
              .filter(([, count]) => count > 0)
              .map(([tbl, count]) => (
                <span key={tbl} className="px-2 py-1 rounded bg-slate-100 text-[11px] font-mono text-slate-700">
                  {tbl}: {count}
                </span>
              ))}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* Versioned UAE Tax Rules Management */}
        <Card
          title={`UAE Tax Rules Versioning (Active: ${currentVersion || 'None'})`}
          subtitle="Audited UAE FTA parameters • Draft, review, approval & locked historical archive"
          action={
            <button
              onClick={startNewDraftFromSelected}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" />
              New Draft Version
            </button>
          }
        >
          <div className="space-y-4">
            {/* Version list */}
            <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
              {ruleVersions.map((rv) => (
                <div
                  key={rv.id}
                  onClick={() => handleSelectRule(rv)}
                  className={`p-3 rounded-lg border cursor-pointer transition ${
                    !showNewDraftForm && selectedRuleId === rv.id
                      ? 'border-teal-500 bg-teal-50/40'
                      : 'border-slate-200 bg-slate-50/60 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-navy-900">{rv.version}</span>
                      <StatusPill status={rv.approvalStatus} />
                      {(rv.approvalStatus === 'active' || rv.approvalStatus === 'archived') && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-slate-500">
                          <Lock className="w-3 h-3" /> Historical Locked
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-500">
                      Effective: {rv.effectiveFrom} {rv.effectiveUntil ? `→ ${rv.effectiveUntil}` : '→ Present'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 mt-1 line-clamp-2">{rv.officialSourceReference}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5" onClick={(e) => e.stopPropagation()}>
                    {rv.approvalStatus === 'draft' && (
                      <button
                        onClick={() => runRuleWorkflowAction(rv, 'submit-review')}
                        disabled={savingRule}
                        className="px-2 py-1 rounded bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-semibold"
                      >
                        Submit Review
                      </button>
                    )}
                    {(rv.approvalStatus === 'draft' || rv.approvalStatus === 'in_review') && (
                      <button
                        onClick={() => runRuleWorkflowAction(rv, 'approve')}
                        disabled={savingRule}
                        className="px-2 py-1 rounded bg-navy-900 hover:bg-navy-800 text-white text-[11px] font-semibold"
                      >
                        Approve Rule
                      </button>
                    )}
                    {rv.approvalStatus === 'approved' && (
                      <button
                        onClick={() => runRuleWorkflowAction(rv, 'activate')}
                        disabled={savingRule}
                        className="px-2 py-1 rounded bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-semibold"
                      >
                        Activate Rule Version
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Metadata + JSON Editor */}
            <div className="border-t border-slate-200 pt-3 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-navy-900 flex items-center gap-1.5">
                  <FileCode2 className="w-4 h-4 text-teal-600" />
                  {showNewDraftForm
                    ? 'Create New Draft Tax Rule Version'
                    : `Rule Payload Editor (${selectedRule?.version || ''})`}
                </span>
                {jsonSyntaxError ? (
                  <span className="text-[11px] font-semibold text-rose-700">JSON Error: {jsonSyntaxError}</span>
                ) : (
                  <span className="text-[11px] font-semibold text-teal-700">Valid JSON Syntax</span>
                )}
              </div>

              {(showNewDraftForm || (selectedRule && !selectedRule.isActive && selectedRule.approvalStatus !== 'archived')) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {showNewDraftForm && (
                    <input
                      type="text"
                      value={draftVersionCode}
                      onChange={(e) => setDraftVersionCode(e.target.value)}
                      placeholder="Version (e.g. UAE-TAX-2026.1)"
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  )}
                  <input
                    type="date"
                    value={draftEffectiveFrom}
                    onChange={(e) => setDraftEffectiveFrom(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                  <input
                    type="date"
                    value={draftEffectiveUntil}
                    onChange={(e) => setDraftEffectiveUntil(e.target.value)}
                    placeholder="Effective until (optional)"
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                  <input
                    type="text"
                    value={draftSourceRef}
                    onChange={(e) => setDraftSourceRef(e.target.value)}
                    placeholder="Official UAE FTA Decree-Law / Cabinet Decision reference"
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 sm:col-span-2"
                  />
                </div>
              )}

              <textarea
                value={ruleJsonText}
                onChange={(e) => handleJsonEditorChange(e.target.value)}
                readOnly={!showNewDraftForm && Boolean(selectedRule?.approvalStatus === 'active' || selectedRule?.approvalStatus === 'archived')}
                rows={10}
                spellCheck={false}
                className={`w-full font-mono text-[11px] p-3 rounded-lg border focus:outline-none ${
                  jsonSyntaxError
                    ? 'border-rose-400 bg-rose-50/40'
                    : 'border-slate-200 bg-slate-50 focus:border-teal-600'
                }`}
              />

              <div className="flex justify-end gap-2">
                {showNewDraftForm ? (
                  <>
                    <button
                      onClick={() => setShowNewDraftForm(false)}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-600"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={createDraftRule}
                      disabled={Boolean(jsonSyntaxError) || savingRule}
                      className="px-3 py-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-50 text-white text-xs font-semibold"
                    >
                      Save New Draft (Unactivated)
                    </button>
                  </>
                ) : (
                  selectedRule &&
                  selectedRule.approvalStatus !== 'active' &&
                  selectedRule.approvalStatus !== 'archived' && (
                    <button
                      onClick={saveDraftEdits}
                      disabled={Boolean(jsonSyntaxError) || savingRule}
                      className="px-3 py-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-50 text-white text-xs font-semibold"
                    >
                      Save Draft Changes
                    </button>
                  )
                )}
              </div>
            </div>
          </div>
        </Card>

        {/* Database Backups Stored in Private Supabase Storage */}
        <Card
          title="Database Backups (Supabase Storage)"
          subtitle="Private bucket database-backups • SHA-256 verified • Safe restore with automatic pre-restore snapshot"
        >
          {backups.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
              No verified Supabase Storage backups exist yet. Click &ldquo;Create Database Backup Now&rdquo; above to create one.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[30rem] overflow-y-auto pr-1">
              {backups.map((b) => (
                <div key={b.id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-navy-900 truncate">{b.fileName}</p>
                      <p className="text-[11px] text-slate-500">
                        {new Date(b.createdAt).toLocaleString()} • {(b.sizeBytes / 1024).toFixed(1)} KB • {b.totalRows} rows •{' '}
                        <span className="font-mono">SHA256:{b.checksumSha256.slice(0, 10)}</span>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        By: {b.createdByEmail} • Bucket: {b.storageBucket}
                        {b.storageObjectPresent === false && (
                          <span className="ml-2 text-rose-700 font-semibold">Object missing in Storage</span>
                        )}
                      </p>
                    </div>
                    <StatusPill status={b.backupStatus} />
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      onClick={() => verifyBackup(b)}
                      disabled={busyBackupId === b.id}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-[11px] font-semibold"
                    >
                      <CheckCircle2 className="w-3 h-3 text-teal-600" />
                      Verify & Details
                    </button>
                    <button
                      onClick={() => downloadBackup(b)}
                      disabled={busyBackupId === b.id}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-navy-900 text-[11px] font-semibold"
                    >
                      <Download className="w-3 h-3 text-navy-700" />
                      Download
                    </button>
                    <button
                      onClick={() => openRestorePreview(b)}
                      disabled={busyBackupId === b.id}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-50 border border-amber-300 hover:bg-amber-100 text-amber-900 text-[11px] font-semibold"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Restore Preview
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Immutable Audit Trail */}
      <Card
        title="Immutable Audit Trail"
        subtitle="Latest 150 append-only system & administrator actions (edits & deletions blocked at API + PostgreSQL level)"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={auditModuleFilter}
              onChange={(e) => setAuditModuleFilter(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs bg-white"
            >
              <option value="">All Modules</option>
              {distinctModules.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={auditSearch}
              onChange={(e) => setAuditSearch(e.target.value)}
              placeholder="Search actor, action, request ID..."
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs w-48"
            />
          </div>
        }
      >
        {filteredLogs.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">No audit records match your current filter.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-3">Timestamp</th>
                  <th className="py-2.5 px-3">Actor</th>
                  <th className="py-2.5 px-3">Module</th>
                  <th className="py-2.5 px-3">Action</th>
                  <th className="py-2.5 px-3">Entity</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Correlation / IP</th>
                  <th className="py-2.5 px-3">Diff / Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLogs.map((l) => (
                  <React.Fragment key={l._id}>
                    <tr>
                      <td className="py-2 px-3 text-slate-500 whitespace-nowrap">
                        {new Date(l.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 px-3 font-medium text-navy-900">{l.actorEmail}</td>
                      <td className="py-2 px-3">{l.module}</td>
                      <td className="py-2 px-3 font-semibold text-teal-700">{l.action}</td>
                      <td className="py-2 px-3">
                        <span>{l.entityType}</span>
                        {l.entityId && (
                          <span className="block text-[10px] font-mono text-slate-400 truncate max-w-[140px]">
                            {l.entityId}
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3">
                        <StatusPill status={l.status || 'success'} />
                      </td>
                      <td className="py-2 px-3 text-[10px] font-mono text-slate-500">
                        {l.requestId ? l.requestId.slice(0, 12) : '—'}
                        {l.ipAddress && <span className="block">{l.ipAddress}</span>}
                      </td>
                      <td className="py-2 px-3">
                        {(l.previousValues || l.newValues || l.details) ? (
                          <button
                            onClick={() => setExpandedAuditId(expandedAuditId === l._id ? null : l._id)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-navy-800 hover:underline"
                          >
                            <Eye className="w-3 h-3" />
                            {expandedAuditId === l._id ? 'Hide' : 'Inspect'}
                          </button>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                    {expandedAuditId === l._id && (
                      <tr className="bg-slate-50">
                        <td colSpan={8} className="p-3">
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] font-mono">
                            {l.previousValues && (
                              <div className="bg-white p-2 rounded border border-slate-200 overflow-x-auto">
                                <span className="font-semibold text-slate-600 block mb-1">Previous Values</span>
                                <pre>{JSON.stringify(l.previousValues, null, 2)}</pre>
                              </div>
                            )}
                            {l.newValues && (
                              <div className="bg-white p-2 rounded border border-slate-200 overflow-x-auto">
                                <span className="font-semibold text-teal-700 block mb-1">New Values</span>
                                <pre>{JSON.stringify(l.newValues, null, 2)}</pre>
                              </div>
                            )}
                            {l.details && (
                              <div className="bg-white p-2 rounded border border-slate-200 overflow-x-auto">
                                <span className="font-semibold text-navy-900 block mb-1">Details</span>
                                <pre>{JSON.stringify(l.details, null, 2)}</pre>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
};
