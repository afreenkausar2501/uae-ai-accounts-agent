import { Response } from 'express';
import { createAsyncRouter } from '../utils/asyncRouter';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, toCompanyRef } from '../db/mappers';
import { generateCode } from '../utils/idGenerator';
import { generateStructuredPdfDocument } from '../services/pdfGenerator';
import { resolveApprovedTaxRules } from '../services/taxRuleService';

const router = createAsyncRouter();

const createComplianceSchema = z.object({
  companyId: z.string().min(1),
  vatComplianceStatus: z.enum(['compliant', 'pending', 'overdue', 'not_applicable']).default('pending'),
  ctComplianceStatus: z.enum(['compliant', 'pending', 'overdue', 'not_applicable']).default('pending'),
  tradeLicenseStatus: z.enum(['compliant', 'pending', 'overdue']).default('pending'),
  nextVatFilingDate: z.string().optional(),
  nextCtFilingDate: z.string().optional(),
  tradeLicenseRenewalDate: z.string().optional(),
});

const taskSchema = z.object({
  companyId: z.string().min(1),
  complianceId: z.string().optional(),
  title: z.string().min(2),
  description: z.string().optional(),
  category: z.enum(['VAT', 'CorporateTax', 'TradeLicense', 'Audit', 'Other']),
  dueDate: z.string().min(4),
  priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
});

function mapComplianceRecord(row: Record<string, any>) {
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    complianceCode: row.compliance_code,
    vatComplianceStatus: row.vat_compliance_status,
    ctComplianceStatus: row.ct_compliance_status,
    tradeLicenseStatus: row.trade_license_status,
    nextVatFilingDate: row.next_vat_filing_date ?? undefined,
    nextCtFilingDate: row.next_ct_filing_date ?? undefined,
    tradeLicenseRenewalDate: row.trade_license_renewal_date ?? undefined,
    overallScorePercent: Number(row.overall_score_percent),
    checklist: row.checklist || [],
    lastReviewedAt: row.last_reviewed_at ?? undefined,
    createdAt: row.created_at,
  };
}

function mapComplianceTask(row: Record<string, any>) {
  const isOverdue = row.status !== 'completed' && new Date(row.due_date).getTime() < Date.now();
  return {
    _id: row.id,
    id: row.id,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    complianceId: row.compliance_id ?? undefined,
    title: row.title,
    description: row.description ?? undefined,
    category: row.category,
    dueDate: row.due_date,
    priority: row.priority,
    status: isOverdue ? 'overdue' : row.status,
    completedAt: row.completed_at ?? undefined,
    createdAt: row.created_at,
  };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  let recQ = supabase
    .from('compliance_records')
    .select('*, companies(id, name, emirate, trn)')
    .is('deleted_at', null)
    .order('updated_at', { ascending: false });
  let taskQ = supabase
    .from('compliance_tasks')
    .select('*, companies(id, name)')
    .is('deleted_at', null)
    .order('due_date', { ascending: true });

  if (typeof req.query.companyId === 'string' && req.query.companyId) {
    recQ = recQ.eq('company_id', req.query.companyId);
    taskQ = taskQ.eq('company_id', req.query.companyId);
  }

  const [recRes, taskRes] = await Promise.all([recQ, taskQ]);
  assertNoDbError(recRes.error, 'List compliance records');
  assertNoDbError(taskRes.error, 'List compliance tasks');

  const records = (recRes.data || []).map(mapComplianceRecord);
  const normalizedTasks = (taskRes.data || []).map(mapComplianceTask);

  res.json({
    records,
    tasks: normalizedTasks,
    summary: {
      completed: normalizedTasks.filter((t) => t.status === 'completed').length,
      pending: normalizedTasks.filter((t) => t.status === 'pending' || t.status === 'in_progress').length,
      overdue: normalizedTasks.filter((t) => t.status === 'overdue').length,
    },
  });
});

router.post('/records', validateBody(createComplianceSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof createComplianceSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company } = await supabase
    .from('companies')
    .select('id, trade_license_expiry')
    .eq('id', data.companyId)
    .is('deleted_at', null)
    .maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const fallbackLicenseDate = company.trade_license_expiry
    ? new Date(company.trade_license_expiry).toISOString().slice(0, 10)
    : undefined;

  const approvedRules = await resolveApprovedTaxRules();
  const checklist = [
    {
      item: 'Verify Trade License Validity & Renewal',
      category: 'TradeLicense',
      completed: data.tradeLicenseStatus === 'compliant',
      dueDate: data.tradeLicenseRenewalDate || fallbackLicenseDate,
    },
    {
      item: `Reconcile Sales & Purchase Ledgers for VAT Return (Due ${approvedRules.vat.filingFrequencyDaysAfterPeriodEnd}d post-period • ${approvedRules.version})`,
      category: 'VAT',
      completed: data.vatComplianceStatus === 'compliant',
      dueDate: data.nextVatFilingDate || undefined,
    },
    {
      item: `Prepare Corporate Tax Trial Balance & Adjustments (Due ${approvedRules.corporateTax.filingDeadlineMonthsAfterPeriodEnd}mo post-FY • ${approvedRules.version})`,
      category: 'CT',
      completed: data.ctComplianceStatus === 'compliant',
      dueDate: data.nextCtFilingDate || undefined,
    },
    {
      item: 'Archive Signed Tax Invoices & Supporting Receipts (5+ Years)',
      category: 'General',
      completed: false,
    },
  ];

  const completedCount = checklist.filter((c) => c.completed).length;
  const overallScorePercent = Math.round((completedCount / checklist.length) * 100);

  const { data: inserted, error } = await supabase
    .from('compliance_records')
    .insert({
      company_id: company.id,
      compliance_code: generateCode('CMP'),
      vat_compliance_status: data.vatComplianceStatus,
      ct_compliance_status: data.ctComplianceStatus,
      trade_license_status: data.tradeLicenseStatus,
      next_vat_filing_date: data.nextVatFilingDate ? data.nextVatFilingDate.slice(0, 10) : null,
      next_ct_filing_date: data.nextCtFilingDate ? data.nextCtFilingDate.slice(0, 10) : null,
      trade_license_renewal_date: data.tradeLicenseRenewalDate
        ? data.tradeLicenseRenewalDate.slice(0, 10)
        : fallbackLicenseDate || null,
      overall_score_percent: overallScorePercent,
      checklist,
      last_reviewed_at: new Date().toISOString(),
    })
    .select('*')
    .single();
  assertNoDbError(error, 'Create compliance record');

  res.status(201).json({ record: mapComplianceRecord(inserted) });
});

router.post('/tasks', validateBody(taskSchema), async (req: AuthRequest, res: Response) => {
  const data = req.body as z.infer<typeof taskSchema>;
  const supabase = getSupabaseAdmin();

  const { data: company } = await supabase.from('companies').select('id').eq('id', data.companyId).is('deleted_at', null).maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const dueStr = data.dueDate.slice(0, 10);
  const { data: inserted, error } = await supabase
    .from('compliance_tasks')
    .insert({
      company_id: company.id,
      compliance_id: data.complianceId || null,
      title: data.title,
      description: data.description || null,
      category: data.category,
      due_date: dueStr,
      priority: data.priority,
      status: new Date(dueStr).getTime() < Date.now() ? 'overdue' : 'pending',
    })
    .select('*')
    .single();
  assertNoDbError(error, 'Create compliance task');
  res.status(201).json({ task: mapComplianceTask(inserted) });
});

router.patch('/tasks/:id/status', async (req: AuthRequest, res: Response) => {
  const { status } = req.body as { status: 'pending' | 'in_progress' | 'completed' | 'overdue' };
  const supabase = getSupabaseAdmin();
  const { data: updated, error } = await supabase
    .from('compliance_tasks')
    .update({
      status,
      ...(status === 'completed' ? { completed_at: new Date().toISOString() } : {}),
    })
    .eq('id', req.params.id)
    .is('deleted_at', null)
    .select('*')
    .maybeSingle();

  assertNoDbError(error, 'Update compliance task status');
  if (!updated) throw new AppError('Compliance task not found', 404);
  res.json({ task: mapComplianceTask(updated) });
});

router.post('/report/:companyId', async (req: AuthRequest, res: Response) => {
  const supabase = getSupabaseAdmin();
  const { data: company } = await supabase
    .from('companies')
    .select('id, name, trn')
    .eq('id', req.params.companyId)
    .is('deleted_at', null)
    .maybeSingle();
  if (!company) throw new AppError('Company not found', 404);

  const { data: tasksData } = await supabase
    .from('compliance_tasks')
    .select('*')
    .eq('company_id', company.id)
    .is('deleted_at', null)
    .order('due_date', { ascending: true });
  const tasks = tasksData || [];

  const reportDoc = await generateStructuredPdfDocument({
    companyId: company.id,
    module: 'compliance',
    sourceEntityType: 'Company',
    sourceEntityId: company.id,
    documentCategory: 'compliance_report',
    title: `UAE Compliance Status Report - ${company.name}`,
    metadataRows: [
      { label: 'Company', value: company.name },
      { label: 'TRN', value: company.trn || 'Not Registered' },
      { label: 'Total Tasks', value: String(tasks.length) },
    ],
    sections: [
      {
        heading: 'Compliance Calendar & Tasks',
        body:
          tasks
            .map((t) => `- [${String(t.status).toUpperCase()}] (${t.category}) ${t.title} — Due: ${String(t.due_date).slice(0, 10)}`)
            .join('\n') || 'No compliance tasks logged.',
      },
    ],
  });

  res.json({ reportDocumentId: reportDoc.id });
});

export default router;
