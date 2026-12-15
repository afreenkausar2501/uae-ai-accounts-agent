import React, { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import { api, extractErrorMessage } from '../services/api';
import { ApprovalItem } from '../types';
import { AlertBanner, Card, LoadingSpinner, StatusBadge } from '../components/ui';

export const ApprovalsPage: React.FC = () => {
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [filter, setFilter] = useState<string>('pending');
  const [loading, setLoading] = useState(true);
  const [notesMap, setNotesMap] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get<{ approvals: ApprovalItem[] }>('/approvals', {
        params: filter ? { status: filter } : undefined,
      });
      setApprovals(res.data.approvals);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [filter]);

  const decide = async (id: string, decision: 'approved' | 'rejected') => {
    setError('');
    setMessage('');
    try {
      await api.post(`/approvals/${id}/decide`, {
        decision,
        reviewerNotes: notesMap[id] || '',
      });
      setMessage(`Approval request ${decision}. Audit log updated.`);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-navy-900">Administrator Approval Queue</h1>
          <p className="text-sm text-slate-500">
            Human-in-the-loop gate: no external filing, declaration, or official signature proceeds without explicit Admin approval.
          </p>
        </div>
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
        >
          <option value="pending">Pending Approvals</option>
          <option value="">All Approval History</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
        </select>
      </div>

      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}
      {message && <AlertBanner type="success" message={message} onDismiss={() => setMessage('')} />}

      <Card>
        {loading ? (
          <LoadingSpinner />
        ) : approvals.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">No approval requests in this view.</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {approvals.map((item) => (
              <div key={item._id} className="py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-navy-900">{item.title}</span>
                    <StatusBadge status={item.status} />
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-600">{item.module}</span>
                  </div>
                  <p className="text-xs text-slate-600">{item.summary}</p>
                  <div className="text-[11px] text-slate-400">
                    Company: {item.companyId?.name || 'N/A'} • Requested by: {item.requestedBy} • {new Date(item.createdAt).toLocaleString()}
                  </div>
                </div>

                {item.status === 'pending' ? (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                    <input
                      type="text"
                      placeholder="Reviewer notes (optional)"
                      value={notesMap[item._id] || ''}
                      onChange={(e) => setNotesMap((m) => ({ ...m, [item._id]: e.target.value }))}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                    />
                    <button
                      onClick={() => decide(item._id, 'approved')}
                      className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold"
                    >
                      <Check className="w-3.5 h-3.5" /> Approve
                    </button>
                    <button
                      onClick={() => decide(item._id, 'rejected')}
                      className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
                    >
                      <X className="w-3.5 h-3.5" /> Reject
                    </button>
                  </div>
                ) : (
                  <div className="text-xs text-slate-500">
                    {item.reviewerNotes && <div>Note: {item.reviewerNotes}</div>}
                    {item.reviewedAt && <div>Reviewed: {new Date(item.reviewedAt).toLocaleString()}</div>}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
};
