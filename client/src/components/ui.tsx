import React from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { openProtectedFile } from '../services/api';
import { Company } from '../types';

export const Card: React.FC<{
  title?: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}> = ({ title, subtitle, action, children, className = '' }) => (
  <div className={`bg-white border border-slate-200 rounded-xl shadow-sm ${className}`}>
    {(title || action) && (
      <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-4">
        <div>
          {title && <h2 className="text-sm font-semibold text-navy-900">{title}</h2>}
          {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
        </div>
        {action}
      </div>
    )}
    <div className="p-5">{children}</div>
  </div>
);

export const StatusBadge: React.FC<{ status: string }> = ({ status }) => {
  const s = (status || '').toLowerCase();
  let cls = 'bg-slate-100 text-slate-700';
  if (['verified', 'approved', 'issued', 'registered', 'finalized', 'completed', 'matched', 'manual_matched', 'valid', 'compliant', 'renewed'].includes(s)) {
    cls = 'bg-teal-50 text-teal-700 border border-teal-200';
  } else if (['pending', 'pending_review', 'pending_approval', 'draft', 'expiring_60', 'expiring_90', 'in_progress', 'reconciling'].includes(s)) {
    cls = 'bg-amber-50 text-amber-700 border border-amber-200';
  } else if (['rejected', 'expired', 'overdue', 'expiring_30', 'unmatched', 'mismatch', 'duplicate'].includes(s)) {
    cls = 'bg-rose-50 text-rose-700 border border-rose-200';
  }
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium capitalize ${cls}`}>
      {status.replace(/_/g, ' ')}
    </span>
  );
};

export const ModuleHeader: React.FC<{
  moduleNumber: number;
  title: string;
  description: string;
  right?: React.ReactNode;
}> = ({ moduleNumber, title, description, right }) => (
  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
    <div>
      <div className="flex items-center gap-2 mb-1">
        <span className="px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider bg-navy-900 text-teal-300 rounded">
          Module {moduleNumber}
        </span>
        <span className="text-xs text-slate-400">UAE Accounts & Tax Compliance</span>
      </div>
      <h1 className="text-xl font-bold text-navy-900">{title}</h1>
      <p className="text-sm text-slate-500 mt-0.5">{description}</p>
    </div>
    {right}
  </div>
);

export const AlertBanner: React.FC<{
  type: 'error' | 'success' | 'info';
  message: string;
  onDismiss?: () => void;
}> = ({ type, message, onDismiss }) => {
  if (!message) return null;
  const styles =
    type === 'error'
      ? 'bg-rose-50 border-rose-200 text-rose-800'
      : type === 'success'
      ? 'bg-teal-50 border-teal-200 text-teal-800'
      : 'bg-navy-50 border-navy-200 text-navy-800';
  return (
    <div className={`mb-4 px-4 py-3 rounded-lg border text-sm flex items-center justify-between gap-3 ${styles}`}>
      <span>{message}</span>
      {onDismiss && (
        <button onClick={onDismiss} className="text-xs font-semibold underline opacity-80 hover:opacity-100">
          Dismiss
        </button>
      )}
    </div>
  );
};

export const CompanySelect: React.FC<{
  companies: Company[];
  value: string;
  onChange: (id: string) => void;
  includeAllOption?: boolean;
  className?: string;
}> = ({ companies, value, onChange, includeAllOption = false, className = '' }) => (
  <select
    value={value}
    onChange={(e) => onChange(e.target.value)}
    className={`w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600 ${className}`}
  >
    {includeAllOption ? <option value="">All Companies</option> : <option value="">Select a UAE Company...</option>}
    {companies.map((c) => (
      <option key={c._id} value={c._id}>
        {c.name} {c.trn ? `(TRN: ${c.trn})` : `(${c.tradeLicenseNumber})`}
      </option>
    ))}
  </select>
);

export const PdfButton: React.FC<{
  documentId?: string;
  label?: string;
}> = ({ documentId, label = 'View PDF' }) => {
  if (!documentId) return null;
  return (
    <button
      type="button"
      onClick={() => openProtectedFile(`/system/files/generated/${documentId}`)}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-navy-200 bg-navy-50 text-navy-800 hover:bg-navy-100 text-xs font-medium transition"
    >
      <FileText className="w-3.5 h-3.5 text-teal-700" />
      {label}
    </button>
  );
};

export const LoadingSpinner: React.FC<{ label?: string }> = ({ label = 'Loading...' }) => (
  <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
    <Loader2 className="w-4 h-4 animate-spin text-teal-600" />
    <span>{label}</span>
  </div>
);
