import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Bot,
  CheckCircle2,
  ShieldCheck,
  Search,
  Bell,
  LogOut,
  Menu,
  X,
  Database,
  FileCheck2,
  Landmark,
  Receipt,
  FileSpreadsheet,
  ClipboardCheck,
  Calculator,
  Building2,
  ClockAlert,
  FileBadge,
  CalendarCheck,
  Scale,
  FileMinus2,
  FileSignature,
  Stamp,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { NotificationItem } from '../types';

export const MODULES_NAV = [
  { num: 1, path: '/modules/data-entry', label: 'Data Entry', icon: Database },
  { num: 2, path: '/modules/data-verification', label: 'Data Verification', icon: FileCheck2 },
  { num: 3, path: '/modules/bank-reconciliation', label: 'Bank Reconciliation', icon: Landmark },
  { num: 4, path: '/modules/invoice-creation', label: 'Invoice Creation', icon: Receipt },
  { num: 5, path: '/modules/vat-declaration', label: 'VAT Reg. Declaration', icon: FileSpreadsheet },
  { num: 6, path: '/modules/vat-registration', label: 'VAT Registration', icon: ClipboardCheck },
  { num: 7, path: '/modules/vat-filing', label: 'Checking VAT Filing', icon: Calculator },
  { num: 8, path: '/modules/ct-filing', label: 'Checking CT Filing', icon: Building2 },
  { num: 9, path: '/modules/expiry-documents', label: 'Expiry Documents', icon: ClockAlert },
  { num: 10, path: '/modules/ct-registration', label: 'CT Registration', icon: FileBadge },
  { num: 11, path: '/modules/compliance', label: 'Creating Compliance', icon: CalendarCheck },
  { num: 12, path: '/modules/fta-reconsideration', label: 'FTA Reconsideration', icon: Scale },
  { num: 13, path: '/modules/deregistration', label: 'De-Registration', icon: FileMinus2 },
  { num: 14, path: '/modules/deregistration-declaration', label: 'Dereg. Declaration', icon: FileSignature },
  { num: 15, path: '/modules/stamp-sign', label: 'Create Stamp & Sign', icon: Stamp },
];

export const DashboardLayout: React.FC = () => {
  const { admin, logout } = useAuth();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<{
    companies: Array<{ _id: string; name: string; trn?: string }>;
    invoices: Array<{ _id: string; invoiceNumber: string; customerName: string }>;
    documents: Array<{ _id: string; title: string }>;
  } | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);

  const loadNotifications = () => {
    api
      .get<{ notifications: NotificationItem[]; unreadCount: number }>('/system/notifications')
      .then((res) => {
        setNotifications(res.data.notifications);
        setUnreadCount(res.data.unreadCount);
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadNotifications();
    const timer = setInterval(loadNotifications, 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults(null);
      return;
    }
    const handle = setTimeout(() => {
      api
        .get('/dashboard/search', { params: { q: trimmed } })
        .then((res) => setSearchResults(res.data))
        .catch(() => {});
    }, 250);
    return () => clearTimeout(handle);
  }, [searchQuery]);

  const markRead = async (id: string) => {
    await api.patch(`/system/notifications/${id}/read`);
    loadNotifications();
  };

  const navItemClass = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition ${
      isActive ? 'bg-teal-600 text-white shadow-sm' : 'text-navy-200 hover:bg-navy-800 hover:text-white'
    }`;

  return (
    <div className="min-h-screen flex bg-slate-50">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-navy-950 text-white flex flex-col transition-transform lg:translate-x-0 lg:static ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-4 py-4 border-b border-navy-800 flex items-center justify-between">
          <div>
            <div className="text-sm font-bold tracking-tight text-white flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-teal-400" />
              UAE AI Accounts
            </div>
            <p className="text-[11px] text-navy-300 mt-0.5">FTA & Corporate Tax Suite</p>
          </div>
          <button onClick={() => setSidebarOpen(false)} className="lg:hidden text-navy-300 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto scrollbar-thin p-3 space-y-1">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-navy-400 px-3 pt-1 pb-1">Core Workspace</div>
          <NavLink to="/" end className={navItemClass} onClick={() => setSidebarOpen(false)}>
            <LayoutDashboard className="w-4 h-4 shrink-0" />
            Executive Dashboard
          </NavLink>
          <NavLink to="/ai-agent" className={navItemClass} onClick={() => setSidebarOpen(false)}>
            <Bot className="w-4 h-4 shrink-0 text-teal-300" />
            Central AI Agent
          </NavLink>
          <NavLink to="/approvals" className={navItemClass} onClick={() => setSidebarOpen(false)}>
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            Admin Approvals
          </NavLink>
          <NavLink to="/audit-backups" className={navItemClass} onClick={() => setSidebarOpen(false)}>
            <ShieldCheck className="w-4 h-4 shrink-0" />
            Audit, Tax Rules & Backups
          </NavLink>

          <div className="text-[10px] font-semibold uppercase tracking-wider text-navy-400 px-3 pt-4 pb-1">
            15 Compliance Modules
          </div>
          {MODULES_NAV.map((mod) => {
            const Icon = mod.icon;
            return (
              <NavLink key={mod.path} to={mod.path} className={navItemClass} onClick={() => setSidebarOpen(false)}>
                <Icon className="w-3.5 h-3.5 shrink-0 opacity-85" />
                <span className="truncate">
                  {mod.num}. {mod.label}
                </span>
              </NavLink>
            );
          })}
        </nav>

        <div className="p-3 border-t border-navy-800 text-xs flex items-center justify-between">
          <div className="truncate">
            <div className="font-semibold text-white truncate">{admin?.name}</div>
            <div className="text-[11px] text-navy-300 truncate">{admin?.email}</div>
          </div>
          <button
            onClick={() => {
              logout();
              navigate('/login');
            }}
            title="Sign out"
            className="p-2 rounded-lg text-navy-300 hover:text-white hover:bg-navy-800"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 flex-1 max-w-xl relative">
            <button onClick={() => setSidebarOpen(true)} className="lg:hidden p-1.5 rounded-lg border border-slate-200 text-slate-600">
              <Menu className="w-5 h-5" />
            </button>
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search companies, TRN, invoice numbers, or documents..."
                className="w-full pl-9 pr-4 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:border-teal-600 focus:outline-none"
              />
              {searchResults && (
                <div className="absolute left-0 right-0 top-10 bg-white border border-slate-200 rounded-xl shadow-lg p-3 z-50 max-h-80 overflow-y-auto">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-slate-500">Search Results</span>
                    <button onClick={() => setSearchQuery('')} className="text-xs text-teal-700 hover:underline">
                      Close
                    </button>
                  </div>
                  {searchResults.companies.length === 0 &&
                  searchResults.invoices.length === 0 &&
                  searchResults.documents.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">No matching records found.</p>
                  ) : (
                    <div className="space-y-2 text-xs">
                      {searchResults.companies.map((c) => (
                        <button
                          key={c._id}
                          onClick={() => {
                            setSearchQuery('');
                            navigate('/modules/data-entry');
                          }}
                          className="block w-full text-left px-2 py-1.5 rounded hover:bg-slate-50"
                        >
                          <span className="font-semibold text-navy-900">Company:</span> {c.name} {c.trn ? `(${c.trn})` : ''}
                        </button>
                      ))}
                      {searchResults.invoices.map((inv) => (
                        <button
                          key={inv._id}
                          onClick={() => {
                            setSearchQuery('');
                            navigate('/modules/invoice-creation');
                          }}
                          className="block w-full text-left px-2 py-1.5 rounded hover:bg-slate-50"
                        >
                          <span className="font-semibold text-teal-700">Invoice:</span> {inv.invoiceNumber} — {inv.customerName}
                        </button>
                      ))}
                      {searchResults.documents.map((doc) => (
                        <button
                          key={doc._id}
                          onClick={() => {
                            setSearchQuery('');
                            navigate('/modules/expiry-documents');
                          }}
                          className="block w-full text-left px-2 py-1.5 rounded hover:bg-slate-50"
                        >
                          <span className="font-semibold text-slate-700">Document:</span> {doc.title}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3 relative">
            <button
              onClick={() => navigate('/ai-agent')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-navy-900 text-white text-xs font-medium hover:bg-navy-800 transition"
            >
              <Bot className="w-3.5 h-3.5 text-teal-300" />
              Ask AI Agent
            </button>

            <button
              onClick={() => setNotifOpen((v) => !v)}
              className="relative p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600"
              aria-label="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 px-1.5 min-w-[18px] h-[18px] rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 top-12 w-80 bg-white border border-slate-200 rounded-xl shadow-xl z-50 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
                  <span className="text-xs font-semibold text-navy-900">Notification Center</span>
                  <button onClick={() => setNotifOpen(false)} className="text-xs text-slate-400 hover:text-slate-700">
                    Close
                  </button>
                </div>
                <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                  {notifications.length === 0 ? (
                    <div className="p-4 text-xs text-slate-500 text-center">No notifications yet.</div>
                  ) : (
                    notifications.map((n) => (
                      <div key={n._id} className={`p-3 text-xs ${n.isRead ? 'bg-white' : 'bg-teal-50/40'}`}>
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold text-navy-900">{n.title}</span>
                          {!n.isRead && (
                            <button onClick={() => markRead(n._id)} className="text-[11px] text-teal-700 hover:underline shrink-0">
                              Mark read
                            </button>
                          )}
                        </div>
                        <p className="text-slate-600 mt-0.5">{n.message}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-7xl w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
};
