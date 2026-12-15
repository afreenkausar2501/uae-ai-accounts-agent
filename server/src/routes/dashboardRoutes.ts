import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { AuthRequest } from '../middleware/auth';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapCompany } from '../db/mappers';
import { computeExpiryStatus } from '../modules/expiryDocuments';

const router = createAsyncRouter();

router.get('/summary', async (_req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();

  const [
    companiesRes,
    invoicesRes,
    vatRegRes,
    ctRegRes,
    vatFilingsRes,
    ctFilingsRes,
    reconRes,
    docsRes,
    tasksRes,
    approvalsRes,
    auditRes,
    finRes,
    vatDeclRes,
    ftaRes,
    deregRes,
  ] = await Promise.all([
    supabase.from('companies').select('id', { count: 'exact', head: true }).is('deleted_at', null),
    supabase.from('invoices').select('id', { count: 'exact', head: true }).is('deleted_at', null),
    supabase.from('vat_registrations').select('id', { count: 'exact', head: true }).is('deleted_at', null),
    supabase.from('corporate_tax_registrations').select('id', { count: 'exact', head: true }).is('deleted_at', null),
    supabase
      .from('vat_filing_reviews')
      .select('id', { count: 'exact', head: true })
      .in('status', ['draft', 'pending_approval'])
      .is('deleted_at', null),
    supabase
      .from('corporate_tax_filing_reviews')
      .select('id', { count: 'exact', head: true })
      .in('status', ['draft', 'pending_approval'])
      .is('deleted_at', null),
    supabase.from('reconciliations').select('status, matched_count, unmatched_count').is('deleted_at', null),
    supabase.from('company_documents').select('expiry_date, status').is('deleted_at', null),
    supabase.from('compliance_tasks').select('status, due_date').is('deleted_at', null),
    supabase.from('approvals').select('id', { count: 'exact', head: true }).eq('status', 'pending').is('deleted_at', null),
    supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(12),
    supabase.from('financial_records').select('transaction_date, type, amount_aed, vat_amount_aed').is('deleted_at', null),
    supabase.from('vat_declarations').select('id', { count: 'exact', head: true }).is('deleted_at', null),
    supabase.from('fta_reconsideration_letters').select('id', { count: 'exact', head: true }).is('deleted_at', null),
    supabase.from('deregistrations').select('id', { count: 'exact', head: true }).is('deleted_at', null),
  ]);

  const totalCompanies = companiesRes.count || 0;
  const totalInvoices = invoicesRes.count || 0;
  const vatRegistrationCases = vatRegRes.count || 0;
  const ctRegistrationCases = ctRegRes.count || 0;
  const pendingVatFilings = vatFilingsRes.count || 0;
  const pendingCtFilings = ctFilingsRes.count || 0;
  const pendingAdminApprovals = approvalsRes.count || 0;
  const vatDeclarationsCount = vatDeclRes.count || 0;
  const ftaLettersCount = ftaRes.count || 0;
  const deregistrationsCount = deregRes.count || 0;

  const reconciliations = reconRes.data || [];
  const docs = docsRes.data || [];
  const complianceTasks = tasksRes.data || [];
  const financialRows = finRes.data || [];

  let expiredDocuments = 0;
  let upcomingExpiryDocuments = 0;
  for (const d of docs) {
    if (d.status === 'renewed') continue;
    const st = computeExpiryStatus(d.expiry_date ? new Date(d.expiry_date) : null);
    if (st === 'expired') expiredDocuments++;
    else if (['expiring_30', 'expiring_60', 'expiring_90'].includes(st)) upcomingExpiryDocuments++;
  }

  const pendingComplianceTasks = complianceTasks.filter((t) => t.status !== 'completed').length;
  const approvedReconciliations = reconciliations.filter((r) => r.status === 'approved').length;

  const monthMap = new Map<string, { month: string; incomeAED: number; expenseAED: number; vatAED: number }>();
  for (const row of financialRows) {
    const monthKey = String(row.transaction_date).slice(0, 7);
    if (!monthMap.has(monthKey)) monthMap.set(monthKey, { month: monthKey, incomeAED: 0, expenseAED: 0, vatAED: 0 });
    const entry = monthMap.get(monthKey)!;
    if (row.type === 'income') entry.incomeAED += Number(row.amount_aed || 0);
    if (row.type === 'expense') entry.expenseAED += Number(row.amount_aed || 0);
    entry.vatAED += Number(row.vat_amount_aed || 0);
  }

  const recentActivities = (auditRes.data || []).map((l) => ({
    _id: l.id,
    id: l.id,
    actorEmail: l.actor_email,
    module: l.module,
    action: l.action,
    entityType: l.entity_type,
    createdAt: l.created_at,
  }));

  res.json({
    kpis: {
      totalCompanies,
      totalInvoices,
      vatRegistrationCases,
      ctRegistrationCases,
      pendingVatFilings,
      pendingCtFilings,
      bankReconciliationStatus: {
        total: reconciliations.length,
        approved: approvedReconciliations,
        pending: reconciliations.length - approvedReconciliations,
      },
      expiredDocuments,
      upcomingExpiryDocuments,
      pendingComplianceTasks,
      pendingAdminApprovals,
    },
    moduleStatus: [
      { slug: 'data-entry', title: 'Data Entry', count: totalCompanies, subtitle: 'Registered companies' },
      { slug: 'data-verification', title: 'Data Verification', count: totalCompanies, subtitle: 'Company audits' },
      { slug: 'bank-reconciliation', title: 'Bank Reconciliation', count: reconciliations.length, subtitle: `${approvedReconciliations} approved` },
      { slug: 'invoice-creation', title: 'Invoice Creation', count: totalInvoices, subtitle: 'Tax invoices' },
      { slug: 'vat-declaration', title: 'VAT Declaration', count: vatDeclarationsCount, subtitle: 'Turnover declarations' },
      { slug: 'vat-registration', title: 'VAT Registration', count: vatRegistrationCases, subtitle: 'FTA cases' },
      { slug: 'vat-filing', title: 'VAT Filing Review', count: pendingVatFilings, subtitle: 'Pending review' },
      { slug: 'ct-filing', title: 'CT Filing Review', count: pendingCtFilings, subtitle: 'Pending review' },
      { slug: 'expiry-documents', title: 'Expiry Documents', count: expiredDocuments + upcomingExpiryDocuments, subtitle: `${expiredDocuments} expired` },
      { slug: 'ct-registration', title: 'CT Registration', count: ctRegistrationCases, subtitle: 'CT cases' },
      { slug: 'compliance', title: 'Compliance', count: pendingComplianceTasks, subtitle: 'Open tasks' },
      { slug: 'fta-reconsideration', title: 'FTA Reconsideration', count: ftaLettersCount, subtitle: 'Drafted letters' },
      { slug: 'deregistration', title: 'De-Registration', count: deregistrationsCount, subtitle: 'Active cases' },
      { slug: 'deregistration-declaration', title: 'Dereg. Declaration', count: deregistrationsCount, subtitle: 'Declarations' },
      { slug: 'stamp-sign', title: 'Stamp & Sign', count: pendingAdminApprovals, subtitle: 'Guarded by approval' },
    ],
    financialChart: Array.from(monthMap.values()).sort((a, b) => a.month.localeCompare(b.month)),
    recentActivities,
  });
});

router.get('/search', async (req: AuthRequest, res: Response) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!q) {
    res.json({ companies: [], invoices: [], documents: [] });
    return;
  }

  const supabase = getSupabaseAdmin();
  const pattern = `%${q}%`;

  const [compRes, invRes, docRes] = await Promise.all([
    supabase
      .from('companies')
      .select('*')
      .is('deleted_at', null)
      .or(`name.ilike.${pattern},trn.ilike.${pattern},trade_license_number.ilike.${pattern}`)
      .limit(10),
    supabase
      .from('invoices')
      .select('id, invoice_number, customer_name')
      .is('deleted_at', null)
      .or(`invoice_number.ilike.${pattern},customer_name.ilike.${pattern}`)
      .limit(10),
    supabase
      .from('company_documents')
      .select('id, title, document_number')
      .is('deleted_at', null)
      .or(`title.ilike.${pattern},document_number.ilike.${pattern}`)
      .limit(10),
  ]);

  assertNoDbError(compRes.error, 'Search companies');
  assertNoDbError(invRes.error, 'Search invoices');
  assertNoDbError(docRes.error, 'Search documents');

  res.json({
    companies: (compRes.data || []).map(mapCompany),
    invoices: (invRes.data || []).map((i) => ({ _id: i.id, id: i.id, invoiceNumber: i.invoice_number, customerName: i.customer_name })),
    documents: (docRes.data || []).map((d) => ({ _id: d.id, id: d.id, title: d.title, documentNumber: d.document_number })),
  });
});

export default router;
