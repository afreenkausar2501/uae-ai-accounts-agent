export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: 'admin';
  lastLoginAt?: string;
}

export interface EntryHistoryItem {
  action: string;
  changedBy: string;
  changedAt: string;
  summary: string;
}

export interface Company {
  _id: string;
  companyCode: string;
  name: string;
  legalName?: string;
  trn?: string;
  corporateTaxTrn?: string;
  tradeLicenseNumber: string;
  tradeLicenseAuthority?: string;
  tradeLicenseExpiry?: string;
  emirate: string;
  address: string;
  email: string;
  phone: string;
  businessActivity?: string;
  financialYearEndMonth: number;
  vatRegistered: boolean;
  ctRegistered: boolean;
  verificationStatus: 'pending_review' | 'verified' | 'rejected';
  verificationNotes?: string;
  entryHistory?: EntryHistoryItem[];
  createdAt: string;
}

export interface FinancialRecord {
  _id: string;
  companyId: string | { _id: string; name: string; trn?: string };
  recordNumber: string;
  type: 'income' | 'expense' | 'asset' | 'liability' | 'equity';
  category: string;
  description: string;
  referenceNumber?: string;
  transactionDate: string;
  amountAED: number;
  vatRate: number;
  vatAmountAED: number;
  totalAmountAED: number;
  vatCategory: string;
  deductibleForCT: boolean;
  verificationStatus: 'pending_review' | 'verified' | 'rejected';
  anomalyFlags: string[];
  reconciled: boolean;
  entryHistory?: EntryHistoryItem[];
}

export interface DashboardSummary {
  kpis: {
    totalCompanies: number;
    totalInvoices: number;
    vatRegistrationCases: number;
    ctRegistrationCases: number;
    pendingVatFilings: number;
    pendingCtFilings: number;
    bankReconciliationStatus: { total: number; approved: number; pending: number };
    expiredDocuments: number;
    upcomingExpiryDocuments: number;
    pendingComplianceTasks: number;
    pendingAdminApprovals: number;
  };
  moduleStatus: Array<{ slug: string; title: string; count: number; subtitle: string }>;
  financialChart: Array<{ month: string; incomeAED: number; expenseAED: number; vatAED: number }>;
  recentActivities: Array<{
    _id: string;
    actorEmail: string;
    module: string;
    action: string;
    entityType: string;
    createdAt: string;
  }>;
}

export interface ApprovalItem {
  _id: string;
  companyId?: { _id: string; name: string; trn?: string };
  module: string;
  entityType: string;
  entityId: string;
  actionType: string;
  title: string;
  summary: string;
  requestedBy: string;
  status: 'pending' | 'approved' | 'rejected' | 'edited_and_approved';
  reviewerNotes?: string;
  reviewedAt?: string;
  createdAt: string;
}

export interface NotificationItem {
  _id: string;
  module: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  linkPath?: string;
  isRead: boolean;
  createdAt: string;
}
