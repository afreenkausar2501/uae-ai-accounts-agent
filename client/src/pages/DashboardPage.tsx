import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Building2,
  Receipt,
  ClipboardCheck,
  FileBadge,
  Calculator,
  Landmark,
  AlertTriangle,
  Clock,
  CalendarCheck,
  CheckCircle2,
  Bot,
  Plus,
  ArrowRight,
} from 'lucide-react';
import { api, extractErrorMessage } from '../services/api';
import { DashboardSummary } from '../types';
import { AlertBanner, Card, LoadingSpinner } from '../components/ui';

export const DashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [aiStatus, setAiStatus] = useState<{ configured: boolean; provider: string; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      api.get<DashboardSummary>('/dashboard/summary'),
      api.get<{ aiStatus: { configured: boolean; provider: string; message: string } }>('/ai/status').catch(() => null),
    ])
      .then(([dashRes, aiRes]) => {
        setData(dashRes.data);
        if (aiRes) setAiStatus(aiRes.data.aiStatus);
      })
      .catch((err) => setError(extractErrorMessage(err)))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <LoadingSpinner label="Loading executive dashboard..." />;
  if (error) return <AlertBanner type="error" message={error} />;
  if (!data) return null;

  const { kpis, moduleStatus, financialChart, recentActivities } = data;
  const maxChartVal = Math.max(1000, ...financialChart.map((d) => Math.max(d.incomeAED, d.expenseAED)));

  const kpiCards = [
    { label: 'Total Companies', value: kpis.totalCompanies, icon: Building2, path: '/modules/data-entry', accent: 'text-navy-900 bg-navy-50' },
    { label: 'Total Invoices', value: kpis.totalInvoices, icon: Receipt, path: '/modules/invoice-creation', accent: 'text-teal-700 bg-teal-50' },
    { label: 'VAT Reg. Cases', value: kpis.vatRegistrationCases, icon: ClipboardCheck, path: '/modules/vat-registration', accent: 'text-navy-800 bg-slate-100' },
    { label: 'CT Reg. Cases', value: kpis.ctRegistrationCases, icon: FileBadge, path: '/modules/ct-registration', accent: 'text-navy-800 bg-slate-100' },
    { label: 'Pending VAT Filings', value: kpis.pendingVatFilings, icon: Calculator, path: '/modules/vat-filing', accent: 'text-amber-700 bg-amber-50' },
    { label: 'Pending CT Filings', value: kpis.pendingCtFilings, icon: Building2, path: '/modules/ct-filing', accent: 'text-amber-700 bg-amber-50' },
    {
      label: 'Bank Reconciliation',
      value: `${kpis.bankReconciliationStatus.approved}/${kpis.bankReconciliationStatus.total}`,
      icon: Landmark,
      path: '/modules/bank-reconciliation',
      accent: 'text-teal-700 bg-teal-50',
    },
    { label: 'Expired Documents', value: kpis.expiredDocuments, icon: AlertTriangle, path: '/modules/expiry-documents', accent: 'text-rose-700 bg-rose-50' },
    { label: 'Expiring Soon (90d)', value: kpis.upcomingExpiryDocuments, icon: Clock, path: '/modules/expiry-documents', accent: 'text-amber-700 bg-amber-50' },
    { label: 'Pending Compliance', value: kpis.pendingComplianceTasks, icon: CalendarCheck, path: '/modules/compliance', accent: 'text-navy-800 bg-slate-100' },
    { label: 'Pending Approvals', value: kpis.pendingAdminApprovals, icon: CheckCircle2, path: '/approvals', accent: 'text-rose-700 bg-rose-50' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Executive Accounts & Tax Dashboard</h1>
          <p className="text-sm text-slate-500">United Arab Emirates VAT, Corporate Tax & Compliance Operations Center</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => navigate('/modules/data-entry')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-navy-900 hover:bg-slate-50"
          >
            <Plus className="w-3.5 h-3.5 text-teal-600" />
            New Company / Entry
          </button>
          <button
            onClick={() => navigate('/modules/invoice-creation')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-navy-900 hover:bg-slate-50"
          >
            <Receipt className="w-3.5 h-3.5 text-teal-600" />
            Create Tax Invoice
          </button>
          <button
            onClick={() => navigate('/ai-agent')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-xs font-semibold text-white"
          >
            <Bot className="w-3.5 h-3.5" />
            Open AI Agent
          </button>
          {aiStatus && !aiStatus.configured && (
            <span className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium">
              AI not configured (Rule-based mode)
            </span>
          )}
        </div>
      </div>

      {/* 11 KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
        {kpiCards.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <button
              key={kpi.label}
              onClick={() => navigate(kpi.path)}
              className="text-left bg-white border border-slate-200 rounded-xl p-4 hover:border-teal-500 hover:shadow-sm transition"
            >
              <div className="flex items-center justify-between mb-2">
                <span className={`p-2 rounded-lg ${kpi.accent}`}>
                  <Icon className="w-4 h-4" />
                </span>
              </div>
              <div className="text-2xl font-bold text-navy-900">{kpi.value}</div>
              <div className="text-xs text-slate-500 mt-0.5">{kpi.label}</div>
            </button>
          );
        })}
      </div>

      {/* Financial Summary Chart & Recent Activities */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card
          title="Financial Summary (AED)"
          subtitle="Monthly Income vs Expenses & VAT across managed UAE companies"
          className="lg:col-span-2"
        >
          {financialChart.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">
              No financial records entered yet. Add transactions in Module 1 (Data Entry) to populate charts.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center gap-4 text-xs">
                <span className="flex items-center gap-1.5 text-navy-900 font-medium">
                  <span className="w-3 h-3 rounded bg-navy-800 inline-block" /> Income (AED)
                </span>
                <span className="flex items-center gap-1.5 text-teal-700 font-medium">
                  <span className="w-3 h-3 rounded bg-teal-500 inline-block" /> Expenses (AED)
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {financialChart.slice(-6).map((bar) => (
                  <div key={bar.month} className="p-3 rounded-lg bg-slate-50 border border-slate-100">
                    <div className="text-xs font-semibold text-navy-900 mb-2">{bar.month}</div>
                    <div className="space-y-2">
                      <div>
                        <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                          <span>Income</span>
                          <span>{bar.incomeAED.toLocaleString()} AED</span>
                        </div>
                        <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
                          <div className="h-full bg-navy-800 rounded-full" style={{ width: `${Math.min(100, (bar.incomeAED / maxChartVal) * 100)}%` }} />
                        </div>
                      </div>
                      <div>
                        <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                          <span>Expenses</span>
                          <span>{bar.expenseAED.toLocaleString()} AED</span>
                        </div>
                        <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
                          <div className="h-full bg-teal-500 rounded-full" style={{ width: `${Math.min(100, (bar.expenseAED / maxChartVal) * 100)}%` }} />
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-500 pt-1 border-t border-slate-200">
                        Total VAT Volume: {bar.vatAED.toLocaleString()} AED
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>

        <Card
          title="Recent Activities"
          subtitle="Live audit trail across all modules"
          action={
            <button onClick={() => navigate('/audit-backups')} className="text-xs font-medium text-teal-700 hover:underline">
              Full Audit Log
            </button>
          }
        >
          {recentActivities.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">No recent activity recorded yet.</p>
          ) : (
            <div className="space-y-3 max-h-72 overflow-y-auto scrollbar-thin">
              {recentActivities.map((act) => (
                <div key={act._id} className="pb-2.5 border-b border-slate-100 last:border-0 text-xs">
                  <div className="font-semibold text-navy-900">{act.action.replace(/_/g, ' ')}</div>
                  <div className="text-slate-500 mt-0.5">
                    {act.module} • {act.actorEmail}
                  </div>
                  <div className="text-[11px] text-slate-400">{new Date(act.createdAt).toLocaleString()}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* 15 Module Status Cards */}
      <Card title="All 15 Compliance & Accounting Modules" subtitle="Click any module card to launch its workspace">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
          {moduleStatus.map((mod, idx) => (
            <button
              key={mod.slug}
              onClick={() => navigate(`/modules/${mod.slug}`)}
              className="text-left p-3.5 rounded-xl border border-slate-200 hover:border-teal-600 hover:bg-teal-50/20 transition group"
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400 mb-1">
                <span>MODULE {idx + 1}</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-teal-600 transition" />
              </div>
              <div className="text-sm font-semibold text-navy-900 truncate">{mod.title}</div>
              <div className="mt-2 flex items-baseline justify-between">
                <span className="text-lg font-bold text-teal-700">{mod.count}</span>
                <span className="text-[11px] text-slate-500">{mod.subtitle}</span>
              </div>
            </button>
          ))}
        </div>
      </Card>
    </div>
  );
};
