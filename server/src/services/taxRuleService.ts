import { z } from 'zod';
import { getSupabaseAdmin } from '../config/supabase';
import {
  calculateCorporateTax,
  computeTaxRuleDiff,
  CURRENT_TAX_RULE_VERSION,
  evaluateVATEligibility,
  getRuleSetForDate,
  getTaxRules,
  syncTaxRuleRegistryFromDbRows,
  TaxRuleApprovalStatus,
  TaxRuleFieldDiff,
  taxRulePayloadSchema,
  TaxRuleValidationResult,
  toIsoDateOnly,
  UAE_TAX_RULES_REGISTRY,
  UAETaxRulePayloadInput,
  UAETaxRuleSet,
  validateTaxRulePayloadComprehensive,
} from '../config/uaeTaxRules';
import { AppError } from '../middleware/errorHandler';
import { IAdmin } from '../types/models';

export interface TaxRuleVersionRecord {
  id: string;
  version: string;
  parentVersion: string | null;
  restoredFromId: string | null;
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
  parentVersion: z.string().trim().max(64).nullable().optional(),
  restoredFromId: z.string().uuid().nullable().optional(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'effectiveFrom must be YYYY-MM-DD'),
  effectiveUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'effectiveUntil must be YYYY-MM-DD')
    .nullable()
    .optional(),
  officialSourceReference: z.string().trim().min(10, 'Official UAE FTA source reference is required'),
  changeSummary: z.string().trim().min(5).max(500).optional(),
  rulesPayload: z.unknown(),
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
  rulesPayload: z.unknown().optional(),
});

let lastCacheSyncMs = 0;
const CACHE_TTL_MS = 30_000;

export function invalidateTaxRuleCache(): void {
  lastCacheSyncMs = 0;
}

function mapTaxRuleRow(row: Record<string, any>): TaxRuleVersionRecord {
  const payload = (row.rules_payload || {}) as Record<string, any>;
  if (payload?.vat?.trnPattern === '^100\\\\d{12}$') {
    payload.vat.trnPattern = '^100\\d{12}$';
  }
  return {
    id: row.id,
    version: row.version,
    parentVersion: row.parent_version ?? null,
    restoredFromId: row.restored_from_id ?? null,
    effectiveFrom: toIsoDateOnly(row.effective_from),
    effectiveUntil: row.effective_until ? toIsoDateOnly(row.effective_until) : null,
    currency: (row.currency || 'AED') as 'AED',
    rulesPayload: payload as UAETaxRulePayloadInput,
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

/**
 * Resolves the approved/active/archived UAE tax rule set from Supabase for live calculations across all 15 modules.
 * Unapproved drafts, in_review, and rejected versions are NEVER applied to live calculations.
 */
export async function resolveApprovedTaxRules(options?: {
  asOfDate?: string;
  version?: string;
  forceRefresh?: boolean;
}): Promise<UAETaxRuleSet> {
  const now = Date.now();
  if (options?.forceRefresh || now - lastCacheSyncMs > CACHE_TTL_MS || process.env.NODE_ENV === 'test') {
    try {
      const supabase = getSupabaseAdmin();
      const { data, error } = await supabase
        .from('tax_rule_versions')
        .select('*')
        .in('approval_status', ['active', 'archived', 'approved'])
        .order('effective_from', { ascending: false });

      if (!error && Array.isArray(data) && data.length > 0) {
        syncTaxRuleRegistryFromDbRows(data);
        lastCacheSyncMs = now;
      }
    } catch {
      // Fallback safely to in-memory registry if Supabase client is unavailable in standalone unit tests
    }
  }

  if (options?.version && UAE_TAX_RULES_REGISTRY[options.version]) {
    const candidate = UAE_TAX_RULES_REGISTRY[options.version];
    if (['active', 'archived', 'approved'].includes(candidate.approvalStatus)) {
      return candidate;
    }
  }
  if (options?.asOfDate) {
    return getRuleSetForDate(options.asOfDate);
  }
  return getTaxRules();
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
    .order('effective_from', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) {
    throw new AppError(`Failed to load UAE tax rule versions: ${error.message}`, 500);
  }

  const rows = (data || []) as Record<string, any>[];
  syncTaxRuleRegistryFromDbRows(rows);
  lastCacheSyncMs = Date.now();

  const versionRecords = rows.map(mapTaxRuleRow);
  const activeRule = versionRecords.find((r) => r.isActive && r.approvalStatus === 'active') || versionRecords[0] || null;

  return {
    currentVersion: activeRule?.version || CURRENT_TAX_RULE_VERSION,
    activeRule,
    versionRecords,
    versions: UAE_TAX_RULES_REGISTRY,
  };
}

export async function validateRulePayloadWithDiff(params: {
  rulesPayload: unknown;
  compareAgainstVersionId?: string;
  effectiveFrom?: string;
  effectiveUntil?: string | null;
  officialSourceReference?: string;
}): Promise<{
  validation: TaxRuleValidationResult;
  diffs: TaxRuleFieldDiff[];
  comparedAgainstVersion?: string;
}> {
  const validation = validateTaxRulePayloadComprehensive(params.rulesPayload, {
    effectiveFrom: params.effectiveFrom,
    effectiveUntil: params.effectiveUntil,
    officialSourceReference: params.officialSourceReference,
  });

  let diffs: TaxRuleFieldDiff[] = [];
  let comparedAgainstVersion: string | undefined;

  if (params.compareAgainstVersionId) {
    const supabase = getSupabaseAdmin();
    const { data: baseRow } = await supabase
      .from('tax_rule_versions')
      .select('version, rules_payload')
      .eq('id', params.compareAgainstVersionId)
      .maybeSingle();

    if (baseRow) {
      comparedAgainstVersion = baseRow.version;
      diffs = computeTaxRuleDiff(baseRow.rules_payload, params.rulesPayload);
    }
  }

  return { validation, diffs, comparedAgainstVersion };
}

export async function createTaxRuleDraft(
  admin: Pick<IAdmin, 'id' | 'email'>,
  input: z.infer<typeof createTaxRuleSchema>
): Promise<{ ruleVersion: TaxRuleVersionRecord; validation: TaxRuleValidationResult }> {
  const supabase = getSupabaseAdmin();

  const validation = validateTaxRulePayloadComprehensive(input.rulesPayload, {
    effectiveFrom: input.effectiveFrom,
    effectiveUntil: input.effectiveUntil ?? null,
    officialSourceReference: input.officialSourceReference,
  });

  if (!validation.schemaValid || !validation.businessValid || !validation.validatedPayload) {
    throw new AppError(
      `Tax rule validation failed: ${[...validation.schemaErrors, ...validation.businessErrors].join(' | ')}`,
      400
    );
  }

  const { data: existing } = await supabase
    .from('tax_rule_versions')
    .select('id')
    .eq('version', input.version)
    .maybeSingle();

  if (existing) {
    throw new AppError(
      `Tax rule version "${input.version}" already exists. Create a new version code instead of overwriting history.`,
      409
    );
  }

  // Strictly create as 'draft' with is_active = FALSE (never auto-activate unverified rules)
  const { data: created, error } = await supabase
    .from('tax_rule_versions')
    .insert({
      version: input.version,
      parent_version: input.parentVersion ?? null,
      restored_from_id: input.restoredFromId ?? null,
      effective_from: input.effectiveFrom,
      effective_until: input.effectiveUntil ?? null,
      currency: validation.validatedPayload.currency,
      rules_payload: validation.validatedPayload,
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

  invalidateTaxRuleCache();
  await listTaxRuleVersions();
  return { ruleVersion: mapTaxRuleRow(created), validation };
}

export async function updateTaxRuleDraft(
  ruleId: string,
  input: z.infer<typeof updateTaxRuleSchema>
): Promise<{ previous: TaxRuleVersionRecord; updated: TaxRuleVersionRecord; validation: TaxRuleValidationResult }> {
  const supabase = getSupabaseAdmin();
  const { data: existing, error } = await supabase.from('tax_rule_versions').select('*').eq('id', ruleId).maybeSingle();
  if (error) throw new AppError(`Failed to load tax rule version: ${error.message}`, 500);
  if (!existing) throw new AppError('Tax rule version not found', 404);

  if (existing.approval_status === 'active' || existing.approval_status === 'archived') {
    throw new AppError(
      `Historical or active tax rule "${existing.version}" is locked and cannot be edited. Save as a new draft version instead.`,
      409
    );
  }

  const nextFrom = input.effectiveFrom ?? toIsoDateOnly(existing.effective_from);
  const nextUntil = input.effectiveUntil !== undefined ? input.effectiveUntil : (existing.effective_until ? toIsoDateOnly(existing.effective_until) : null);
  const nextSource = input.officialSourceReference ?? existing.official_source_reference;
  const candidatePayload = input.rulesPayload !== undefined ? input.rulesPayload : existing.rules_payload;

  const validation = validateTaxRulePayloadComprehensive(candidatePayload, {
    effectiveFrom: nextFrom,
    effectiveUntil: nextUntil,
    officialSourceReference: nextSource,
  });

  if (!validation.schemaValid || !validation.businessValid || !validation.validatedPayload) {
    throw new AppError(
      `Tax rule validation failed: ${[...validation.schemaErrors, ...validation.businessErrors].join(' | ')}`,
      400
    );
  }

  const { data: updatedRow, error: updErr } = await supabase
    .from('tax_rule_versions')
    .update({
      ...(input.effectiveFrom ? { effective_from: input.effectiveFrom } : {}),
      ...(input.effectiveUntil !== undefined ? { effective_until: input.effectiveUntil } : {}),
      ...(input.officialSourceReference ? { official_source_reference: input.officialSourceReference } : {}),
      ...(input.changeSummary !== undefined ? { change_summary: input.changeSummary } : {}),
      ...(input.rulesPayload !== undefined
        ? { rules_payload: validation.validatedPayload, currency: validation.validatedPayload.currency }
        : {}),
      ...(existing.approval_status === 'approved'
        ? { approval_status: 'draft', approved_by: null, approved_by_email: null, approved_at: null }
        : {}),
    })
    .eq('id', ruleId)
    .select('*')
    .single();

  if (updErr || !updatedRow) {
    throw new AppError(`Failed to update tax rule draft: ${updErr?.message || 'Unknown error'}`, 500);
  }

  invalidateTaxRuleCache();
  await listTaxRuleVersions();
  return { previous: mapTaxRuleRow(existing), updated: mapTaxRuleRow(updatedRow), validation };
}

export async function restoreRuleVersionAsDraft(
  sourceRuleId: string,
  admin: Pick<IAdmin, 'id' | 'email'>,
  options: { newVersion: string; changeSummary?: string }
): Promise<{ source: TaxRuleVersionRecord; restoredDraft: TaxRuleVersionRecord; validation: TaxRuleValidationResult }> {
  const supabase = getSupabaseAdmin();
  const { data: sourceRow, error } = await supabase
    .from('tax_rule_versions')
    .select('*')
    .eq('id', sourceRuleId)
    .maybeSingle();
  if (error) throw new AppError(`Failed to load source rule version: ${error.message}`, 500);
  if (!sourceRow) throw new AppError('Source tax rule version not found', 404);

  const source = mapTaxRuleRow(sourceRow);
  const { ruleVersion, validation } = await createTaxRuleDraft(admin, {
    version: options.newVersion,
    parentVersion: source.version,
    restoredFromId: source.id,
    effectiveFrom: new Date().toISOString().slice(0, 10),
    effectiveUntil: null,
    officialSourceReference: source.officialSourceReference,
    changeSummary: options.changeSummary || `Restored as new draft from historical version ${source.version}`,
    rulesPayload: source.rulesPayload,
  });

  return { source, restoredDraft: ruleVersion, validation };
}

export async function compareTaxRuleVersions(versionIdA: string, versionIdB: string): Promise<{
  versionA: TaxRuleVersionRecord;
  versionB: TaxRuleVersionRecord;
  diffs: TaxRuleFieldDiff[];
}> {
  const supabase = getSupabaseAdmin();
  const [resA, resB] = await Promise.all([
    supabase.from('tax_rule_versions').select('*').eq('id', versionIdA).maybeSingle(),
    supabase.from('tax_rule_versions').select('*').eq('id', versionIdB).maybeSingle(),
  ]);

  if (resA.error || !resA.data) throw new AppError('First tax rule version not found', 404);
  if (resB.error || !resB.data) throw new AppError('Second tax rule version not found', 404);

  const versionA = mapTaxRuleRow(resA.data);
  const versionB = mapTaxRuleRow(resB.data);
  const diffs = computeTaxRuleDiff(versionA.rulesPayload, versionB.rulesPayload);

  return { versionA, versionB, diffs };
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
      throw new AppError(
        `Only draft or rejected versions can be submitted for review (current: ${existing.approval_status}).`,
        400
      );
    }
    const validation = validateTaxRulePayloadComprehensive(existing.rules_payload, {
      effectiveFrom: toIsoDateOnly(existing.effective_from),
      effectiveUntil: existing.effective_until ? toIsoDateOnly(existing.effective_until) : null,
      officialSourceReference: existing.official_source_reference,
    });
    if (!validation.schemaValid || !validation.businessValid) {
      throw new AppError(
        `Cannot submit invalid tax rule for review: ${[...validation.schemaErrors, ...validation.businessErrors].join(' | ')}`,
        400
      );
    }

    const { data: upd, error: uErr } = await supabase
      .from('tax_rule_versions')
      .update({ approval_status: 'in_review' })
      .eq('id', ruleId)
      .select('*')
      .single();
    if (uErr || !upd) throw new AppError(`Submit for review failed: ${uErr?.message}`, 500);
    invalidateTaxRuleCache();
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
    invalidateTaxRuleCache();
    await listTaxRuleVersions();
    return { previous: prev, updated: mapTaxRuleRow(upd) };
  }

  if (targetAction === 'approve') {
    if (existing.approval_status !== 'in_review' && existing.approval_status !== 'draft') {
      throw new AppError(`Only draft or in_review versions can be approved (current: ${existing.approval_status}).`, 400);
    }
    const validation = validateTaxRulePayloadComprehensive(existing.rules_payload, {
      effectiveFrom: toIsoDateOnly(existing.effective_from),
      effectiveUntil: existing.effective_until ? toIsoDateOnly(existing.effective_until) : null,
      officialSourceReference: existing.official_source_reference,
    });
    if (!validation.schemaValid || !validation.businessValid) {
      throw new AppError(
        `Approval blocked by rule validation errors: ${[...validation.schemaErrors, ...validation.businessErrors].join(' | ')}`,
        400
      );
    }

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
    invalidateTaxRuleCache();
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

  // Archive previous active version instead of overwriting history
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
        effective_until: activeRow.effective_until ? toIsoDateOnly(activeRow.effective_until) : toIsoDateOnly(existing.effective_from),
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

  invalidateTaxRuleCache();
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
  const resolvedRule = await resolveApprovedTaxRules({
    version: params.ruleVersion,
    asOfDate: params.taxPeriodEnd,
    forceRefresh: true,
  });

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
    isApprovedForLiveUse: ['active', 'archived', 'approved'].includes(resolvedRule.approvalStatus),
    approvalStatus: resolvedRule.approvalStatus,
    effectiveFrom: resolvedRule.effectiveFrom,
    effectiveUntil: resolvedRule.effectiveUntil,
    officialSourceReference: resolvedRule.officialSourceReference,
    vatCheck,
    ctCheck,
  };
}

export async function getModuleTaxRuleBindings() {
  const active = await resolveApprovedTaxRules({ forceRefresh: true });
  return {
    activeVersion: active.version,
    effectiveFrom: active.effectiveFrom,
    effectiveUntil: active.effectiveUntil,
    bindings: [
      { module: '1. data-entry', parameters: [`VAT standard rate (${(active.vat.standardRate * 100).toFixed(0)}%)`, `TRN pattern (${active.vat.trnPattern})`] },
      { module: '2. data-verification', parameters: [`TRN validation (${active.vat.trnPattern})`, `Standard VAT rate (${(active.vat.standardRate * 100).toFixed(0)}%)`] },
      { module: '3. bank-reconciliation', parameters: [`Currency (${active.currency})`, `Active rule traceability (${active.version})`] },
      { module: '4. invoice-creation', parameters: [`VAT standard rate (${(active.vat.standardRate * 100).toFixed(0)}%)`, `VAT zero rate (${active.vat.zeroRate}%)`, `Supplier/Customer TRN regex`] },
      { module: '5. vat-declaration', parameters: [`Mandatory VAT (${active.vat.mandatoryRegistrationThresholdAED} AED)`, `Voluntary VAT (${active.vat.voluntaryRegistrationThresholdAED} AED)`] },
      { module: '6. vat-registration', parameters: [`Mandatory VAT threshold (${active.vat.mandatoryRegistrationThresholdAED} AED)`, `TRN pattern (${active.vat.trnPattern})`] },
      { module: '7. vat-filing', parameters: [`Standard VAT rate (${(active.vat.standardRate * 100).toFixed(0)}%)`, `Filing cycle (${active.vat.filingFrequencyDaysAfterPeriodEnd} days)`] },
      { module: '8. ct-filing', parameters: [`CT rate (${active.corporateTax.standardRatePercent}%)`, `0% bracket (${active.corporateTax.zeroRateThresholdAED} AED)`, `SBR (${active.corporateTax.smallBusinessReliefRevenueThresholdAED} AED)`, `Entertainment (${active.corporateTax.entertainmentDeductiblePercent}%)`] },
      { module: '9. expiry-documents', parameters: [`Statutory document tracking & Tax Period alignment (${active.version})`] },
      { module: '10. ct-registration', parameters: [`CT filing deadline (${active.corporateTax.filingDeadlineMonthsAfterPeriodEnd} months)`, `Entity categories (${active.applicableEntityCategories.length})`] },
      { module: '11. compliance', parameters: [`VAT filing cycle (${active.vat.filingFrequencyDaysAfterPeriodEnd}d)`, `CT deadline (${active.corporateTax.filingDeadlineMonthsAfterPeriodEnd}mo)`, `Statutory penalty alerts`] },
      { module: '12. fta-reconsideration', parameters: [`VAT/CT statutory penalties`, `Official FTA legislative references`] },
      { module: '13. deregistration', parameters: [`VAT mandatory dereg (${active.vat.deregistrationMandatoryThresholdAED} AED)`, `Voluntary dereg (${active.vat.deregistrationVoluntaryThresholdAED} AED)`, `Min months (${active.vat.minMonthsBeforeVoluntaryDeregistration})`] },
      { module: '14. deregistration-declaration', parameters: [`VAT/CT deregistration thresholds & rule (${active.version})`] },
      { module: '15. stamp-sign', parameters: [`Approved rule version & legal declaration governance (${active.version})`] },
    ],
  };
}
