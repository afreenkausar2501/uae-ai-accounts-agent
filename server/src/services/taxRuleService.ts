import { z } from 'zod';
import { getSupabaseAdmin } from '../config/supabase';
import {
  calculateCorporateTax,
  CURRENT_TAX_RULE_VERSION,
  evaluateVATEligibility,
  getTaxRules,
  syncTaxRuleRegistryFromDbRows,
  TaxRuleApprovalStatus,
  taxRulePayloadSchema,
  UAE_TAX_RULES_REGISTRY,
  UAETaxRulePayloadInput,
} from '../config/uaeTaxRules';
import { AppError } from '../middleware/errorHandler';
import { IAdmin } from '../types/models';

export interface TaxRuleVersionRecord {
  id: string;
  version: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  currency: 'AED';
  rulesPayload: UAETaxRulePayloadInput;
  officialSourceReference: string;
  approvalStatus: TaxRuleApprovalStatus;
  isActive: boolean;
  changeSummary: string | null;
  createdByEmail: string;
  approvedByEmail: string | null;
  approvedAt: string | null;
  activatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const createTaxRuleSchema = z.object({
  version: z
    .string()
    .trim()
    .min(4)
    .max(64)
    .regex(/^[A-Z0-9._-]+$/i, 'Version identifier must contain only letters, digits, dots, dashes, or underscores'),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'effectiveFrom must be YYYY-MM-DD'),
  effectiveUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'effectiveUntil must be YYYY-MM-DD')
    .nullable()
    .optional(),
  officialSourceReference: z.string().trim().min(10, 'Official UAE FTA source reference is required'),
  changeSummary: z.string().trim().min(5).max(500).optional(),
  rulesPayload: taxRulePayloadSchema,
});

export const updateTaxRuleSchema = z.object({
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  effectiveUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  officialSourceReference: z.string().trim().min(10).optional(),
  changeSummary: z.string().trim().min(5).max(500).optional(),
  rulesPayload: taxRulePayloadSchema.optional(),
});

function mapTaxRuleRow(row: Record<string, any>): TaxRuleVersionRecord {
  return {
    id: row.id,
    version: row.version,
    effectiveFrom: String(row.effective_from).slice(0, 10),
    effectiveUntil: row.effective_until ? String(row.effective_until).slice(0, 10) : null,
    currency: (row.currency || 'AED') as 'AED',
    rulesPayload: row.rules_payload as UAETaxRulePayloadInput,
    officialSourceReference: row.official_source_reference,
    approvalStatus: row.approval_status as TaxRuleApprovalStatus,
    isActive: Boolean(row.is_active),
    changeSummary: row.change_summary ?? null,
    createdByEmail: row.created_by_email,
    approvedByEmail: row.approved_by_email ?? null,
    approvedAt: row.approved_at ?? null,
    activatedAt: row.activated_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listTaxRuleVersions(): Promise<{
  currentVersion: string;
  activeRule: TaxRuleVersionRecord | null;
  versionRecords: TaxRuleVersionRecord[];
  versions: Record<string, unknown>;
}> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('tax_rule_versions')
    .select('*')
    .order('effective_from', { ascending: false });

  if (error) {
    throw new AppError(`Failed to load UAE tax rule versions: ${error.message}`, 500);
  }

  const rows = (data || []) as Record<string, any>[];
  syncTaxRuleRegistryFromDbRows(rows);
  const versionRecords = rows.map(mapTaxRuleRow);
  const activeRule = versionRecords.find((r) => r.isActive && r.approvalStatus === 'active') || versionRecords[0] || null;

  return {
    currentVersion: activeRule?.version || CURRENT_TAX_RULE_VERSION,
    activeRule,
    versionRecords,
    versions: UAE_TAX_RULES_REGISTRY,
  };
}

export async function createTaxRuleDraft(
  admin: Pick<IAdmin, 'id' | 'email'>,
  input: z.infer<typeof createTaxRuleSchema>
): Promise<TaxRuleVersionRecord> {
  const supabase = getSupabaseAdmin();

  if (input.effectiveUntil && input.effectiveUntil < input.effectiveFrom) {
    throw new AppError('effectiveUntil cannot be earlier than effectiveFrom', 400);
  }

  const { data: existing } = await supabase
    .from('tax_rule_versions')
    .select('id')
    .eq('version', input.version)
    .maybeSingle();

  if (existing) {
    throw new AppError(`Tax rule version "${input.version}" already exists. Create a new version code instead of overwriting history.`, 409);
  }

  // Strictly create as 'draft' with is_active = FALSE (never auto-activate unverified rules)
  const { data: created, error } = await supabase
    .from('tax_rule_versions')
    .insert({
      version: input.version,
      effective_from: input.effectiveFrom,
      effective_until: input.effectiveUntil ?? null,
      currency: input.rulesPayload.currency,
      rules_payload: input.rulesPayload,
      official_source_reference: input.officialSourceReference,
      approval_status: 'draft',
      is_active: false,
      change_summary: input.changeSummary || null,
      created_by: admin.id,
      created_by_email: admin.email,
    })
    .select('*')
    .single();

  if (error || !created) {
    throw new AppError(`Failed to create draft tax rule version: ${error?.message || 'Unknown DB error'}`, 500);
  }

  await listTaxRuleVersions();
  return mapTaxRuleRow(created);
}

export async function updateTaxRuleDraft(
  ruleId: string,
  input: z.infer<typeof updateTaxRuleSchema>
): Promise<{ previous: TaxRuleVersionRecord; updated: TaxRuleVersionRecord }> {
  const supabase = getSupabaseAdmin();
  const { data: existing, error } = await supabase.from('tax_rule_versions').select('*').eq('id', ruleId).maybeSingle();
  if (error) throw new AppError(`Failed to load tax rule version: ${error.message}`, 500);
  if (!existing) throw new AppError('Tax rule version not found', 404);

  if (existing.approval_status === 'active' || existing.approval_status === 'archived') {
    throw new AppError(
      `Historical or active tax rule "${existing.version}" is locked and cannot be edited. Create a new draft version instead.`,
      409
    );
  }

  const nextFrom = input.effectiveFrom ?? String(existing.effective_from).slice(0, 10);
  const nextUntil = input.effectiveUntil !== undefined ? input.effectiveUntil : existing.effective_until;
  if (nextUntil && nextUntil < nextFrom) {
    throw new AppError('effectiveUntil cannot be earlier than effectiveFrom', 400);
  }

  const { data: updatedRow, error: updErr } = await supabase
    .from('tax_rule_versions')
    .update({
      ...(input.effectiveFrom ? { effective_from: input.effectiveFrom } : {}),
      ...(input.effectiveUntil !== undefined ? { effective_until: input.effectiveUntil } : {}),
      ...(input.officialSourceReference ? { official_source_reference: input.officialSourceReference } : {}),
      ...(input.changeSummary !== undefined ? { change_summary: input.changeSummary } : {}),
      ...(input.rulesPayload ? { rules_payload: input.rulesPayload, currency: input.rulesPayload.currency } : {}),
      // Reset back to draft if an approved rule is modified before activation
      ...(existing.approval_status === 'approved' ? { approval_status: 'draft', approved_by: null, approved_by_email: null, approved_at: null } : {}),
    })
    .eq('id', ruleId)
    .select('*')
    .single();

  if (updErr || !updatedRow) {
    throw new AppError(`Failed to update tax rule draft: ${updErr?.message || 'Unknown error'}`, 500);
  }

  await listTaxRuleVersions();
  return { previous: mapTaxRuleRow(existing), updated: mapTaxRuleRow(updatedRow) };
}

export async function transitionTaxRuleStatus(
  ruleId: string,
  admin: Pick<IAdmin, 'id' | 'email'>,
  targetAction: 'submit_review' | 'approve' | 'reject' | 'activate'
): Promise<{ previous: TaxRuleVersionRecord; updated: TaxRuleVersionRecord }> {
  const supabase = getSupabaseAdmin();
  const { data: existing, error } = await supabase.from('tax_rule_versions').select('*').eq('id', ruleId).maybeSingle();
  if (error) throw new AppError(`Failed to fetch tax rule version: ${error.message}`, 500);
  if (!existing) throw new AppError('Tax rule version not found', 404);

  const prev = mapTaxRuleRow(existing);
  const nowIso = new Date().toISOString();

  if (targetAction === 'submit_review') {
    if (existing.approval_status !== 'draft' && existing.approval_status !== 'rejected') {
      throw new AppError(`Only draft or rejected versions can be submitted for review (current: ${existing.approval_status}).`, 400);
    }
    const { data: upd, error: uErr } = await supabase
      .from('tax_rule_versions')
      .update({ approval_status: 'in_review' })
      .eq('id', ruleId)
      .select('*')
      .single();
    if (uErr || !upd) throw new AppError(`Submit for review failed: ${uErr?.message}`, 500);
    await listTaxRuleVersions();
    return { previous: prev, updated: mapTaxRuleRow(upd) };
  }

  if (targetAction === 'reject') {
    if (existing.approval_status === 'active' || existing.approval_status === 'archived') {
      throw new AppError('Cannot reject an active or archived historical tax rule.', 400);
    }
    const { data: upd, error: uErr } = await supabase
      .from('tax_rule_versions')
      .update({ approval_status: 'rejected', is_active: false })
      .eq('id', ruleId)
      .select('*')
      .single();
    if (uErr || !upd) throw new AppError(`Reject failed: ${uErr?.message}`, 500);
    await listTaxRuleVersions();
    return { previous: prev, updated: mapTaxRuleRow(upd) };
  }

  if (targetAction === 'approve') {
    if (existing.approval_status !== 'in_review' && existing.approval_status !== 'draft') {
      throw new AppError(`Only draft or in_review versions can be approved (current: ${existing.approval_status}).`, 400);
    }
    // Validate JSON payload cleanly before allowing Admin approval
    taxRulePayloadSchema.parse(existing.rules_payload);

    const { data: upd, error: uErr } = await supabase
      .from('tax_rule_versions')
      .update({
        approval_status: 'approved',
        approved_by: admin.id,
        approved_by_email: admin.email,
        approved_at: nowIso,
      })
      .eq('id', ruleId)
      .select('*')
      .single();
    if (uErr || !upd) throw new AppError(`Approval failed: ${uErr?.message}`, 500);
    await listTaxRuleVersions();
    return { previous: prev, updated: mapTaxRuleRow(upd) };
  }

  // Activate: strictly requires prior 'approved' status! Never auto-activate draft/unverified tax changes.
  if (existing.approval_status !== 'approved') {
    throw new AppError(
      `Tax rule "${existing.version}" must be formally approved before activation (current status: ${existing.approval_status}).`,
      400
    );
  }
  taxRulePayloadSchema.parse(existing.rules_payload);

  // Archive current active version instead of deleting or overwriting it
  const { data: currentActives } = await supabase
    .from('tax_rule_versions')
    .select('id, version, effective_until')
    .eq('is_active', true);

  for (const activeRow of currentActives || []) {
    if (activeRow.id === ruleId) continue;
    await supabase
      .from('tax_rule_versions')
      .update({
        is_active: false,
        approval_status: 'archived',
        effective_until: activeRow.effective_until || String(existing.effective_from).slice(0, 10),
      })
      .eq('id', activeRow.id);
  }

  const { data: activated, error: actErr } = await supabase
    .from('tax_rule_versions')
    .update({
      is_active: true,
      approval_status: 'active',
      activated_at: nowIso,
    })
    .eq('id', ruleId)
    .select('*')
    .single();

  if (actErr || !activated) {
    throw new AppError(`Activation failed: ${actErr?.message || 'Unknown error'}`, 500);
  }

  await listTaxRuleVersions();
  return { previous: prev, updated: mapTaxRuleRow(activated) };
}

export async function validateTaxCalculationAgainstRule(params: {
  ruleVersion?: string;
  taxPeriodEnd?: string;
  trailing12MonthsTaxableTurnoverAED?: number;
  expectedNext30DaysTaxableTurnoverAED?: number;
  accountingProfitAED?: number;
  annualRevenueAED?: number;
  nonDeductibleAddBacksAED?: number;
  entertainmentExpensesAED?: number;
  electSmallBusinessRelief?: boolean;
}) {
  await listTaxRuleVersions();
  const resolvedRule = getTaxRules(params.ruleVersion, params.taxPeriodEnd);

  const vatCheck =
    typeof params.trailing12MonthsTaxableTurnoverAED === 'number'
      ? evaluateVATEligibility({
          trailing12MonthsTaxableTurnoverAED: params.trailing12MonthsTaxableTurnoverAED,
          expectedNext30DaysTaxableTurnoverAED: params.expectedNext30DaysTaxableTurnoverAED || 0,
          ruleVersion: resolvedRule.version,
          taxPeriodDate: params.taxPeriodEnd,
        })
      : null;

  const ctCheck =
    typeof params.accountingProfitAED === 'number'
      ? calculateCorporateTax({
          accountingProfitAED: params.accountingProfitAED,
          annualRevenueAED: params.annualRevenueAED ?? params.accountingProfitAED,
          nonDeductibleAddBacksAED: params.nonDeductibleAddBacksAED,
          entertainmentExpensesAED: params.entertainmentExpensesAED,
          taxPeriodEnd: params.taxPeriodEnd || '2025-12-31',
          electSmallBusinessRelief: params.electSmallBusinessRelief,
          ruleVersion: resolvedRule.version,
        })
      : null;

  return {
    resolvedRuleVersion: resolvedRule.version,
    approvalStatus: resolvedRule.approvalStatus,
    effectiveFrom: resolvedRule.effectiveFrom,
    effectiveUntil: resolvedRule.effectiveUntil,
    officialSourceReference: resolvedRule.officialSourceReference,
    vatCheck,
    ctCheck,
  };
}
