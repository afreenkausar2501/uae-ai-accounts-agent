import { z } from 'zod';

/**
 * Versioned & Configurable UAE Tax Rules
 * Official Sources:
 * - VAT: UAE Federal Decree-Law No. 8 of 2017 on Value Added Tax; Cabinet Decision No. 52 of 2017 (as amended, incl. Cabinet Decision No. 100 of 2024); Cabinet Decisions No. 40 of 2017 & No. 49 of 2021
 * - Corporate Tax: UAE Federal Decree-Law No. 47 of 2022 on the Taxation of Corporations and Businesses; Cabinet Decision No. 116 of 2022; Ministerial Decision No. 73 of 2023; Cabinet Decision No. 75 of 2023
 *
 * NOTE: Every tax calculation stores `ruleVersion` and `taxPeriod` for audit traceability.
 * Historical tax rules are never silently overwritten; unapproved drafts never affect live calculations.
 */

export type TaxRuleApprovalStatus = 'draft' | 'in_review' | 'approved' | 'active' | 'archived' | 'rejected';

export interface UAETaxRuleSet {
  version: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  currency: 'AED';
  approvalStatus: TaxRuleApprovalStatus;
  officialSourceReference: string;
  applicableEntityCategories: string[];
  lastUpdatedAt?: string;
  createdBy?: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  vat: {
    standardRate: number;
    zeroRate: number;
    mandatoryRegistrationThresholdAED: number;
    voluntaryRegistrationThresholdAED: number;
    deregistrationMandatoryThresholdAED: number;
    deregistrationVoluntaryThresholdAED: number;
    minMonthsBeforeVoluntaryDeregistration: number;
    trnPattern: string;
    trnRegex: RegExp;
    filingFrequencyDaysAfterPeriodEnd: number;
    filingRequirements: string;
    penalties: {
      lateRegistrationAED: number;
      lateFilingFirstAED: number;
      lateFilingRepeatWithin24MonthsAED: number;
      lateDeregistrationMonthlyAED: number;
      lateDeregistrationMaxAED: number;
    };
  };
  corporateTax: {
    standardRatePercent: number;
    zeroRateThresholdAED: number;
    smallBusinessReliefRevenueThresholdAED: number;
    smallBusinessReliefEligibleUntil: string;
    entertainmentDeductiblePercent: number;
    filingDeadlineMonthsAfterPeriodEnd: number;
    filingRequirements: string;
    nonDeductibleCategories: string[];
    penalties: {
      lateRegistrationAED: number;
      lateFilingMonthlyFirst12MonthsAED: number;
      lateFilingMonthlyFromMonth13AED: number;
      latePaymentAnnualPercent: number;
    };
  };
}

export const taxRulePayloadSchema = z.object({
  currency: z.literal('AED'),
  applicableEntityCategories: z.array(z.string().trim().min(2)).min(1),
  vat: z.object({
    standardRate: z.number().min(0).max(1),
    zeroRate: z.number().min(0).max(1),
    mandatoryRegistrationThresholdAED: z.number().positive(),
    voluntaryRegistrationThresholdAED: z.number().positive(),
    deregistrationMandatoryThresholdAED: z.number().nonnegative(),
    deregistrationVoluntaryThresholdAED: z.number().nonnegative(),
    minMonthsBeforeVoluntaryDeregistration: z.number().int().nonnegative(),
    trnPattern: z
      .string()
      .min(3)
      .refine((pattern) => {
        try {
          new RegExp(pattern);
          return true;
        } catch {
          return false;
        }
      }, 'trnPattern must be a valid regular expression'),
    filingFrequencyDaysAfterPeriodEnd: z.number().int().positive(),
    filingRequirements: z.string().trim().min(5),
    penalties: z.object({
      lateRegistrationAED: z.number().nonnegative(),
      lateFilingFirstAED: z.number().nonnegative(),
      lateFilingRepeatWithin24MonthsAED: z.number().nonnegative(),
      lateDeregistrationMonthlyAED: z.number().nonnegative(),
      lateDeregistrationMaxAED: z.number().nonnegative(),
    }),
  }),
  corporateTax: z.object({
    standardRatePercent: z.number().min(0).max(100),
    zeroRateThresholdAED: z.number().nonnegative(),
    smallBusinessReliefRevenueThresholdAED: z.number().nonnegative(),
    smallBusinessReliefEligibleUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
    entertainmentDeductiblePercent: z.number().min(0).max(100),
    filingDeadlineMonthsAfterPeriodEnd: z.number().int().positive(),
    filingRequirements: z.string().trim().min(5),
    nonDeductibleCategories: z.array(z.string().trim().min(2)).min(1),
    penalties: z.object({
      lateRegistrationAED: z.number().nonnegative(),
      lateFilingMonthlyFirst12MonthsAED: z.number().nonnegative(),
      lateFilingMonthlyFromMonth13AED: z.number().nonnegative(),
      latePaymentAnnualPercent: z.number().min(0).max(100),
    }),
  }),
});

export type UAETaxRulePayloadInput = z.infer<typeof taxRulePayloadSchema>;

export interface TaxRuleValidationResult {
  schemaValid: boolean;
  businessValid: boolean;
  schemaErrors: string[];
  businessErrors: string[];
  businessWarnings: string[];
  validatedPayload?: UAETaxRulePayloadInput;
}

export interface TaxRuleFieldDiff {
  path: string;
  changeType: 'added' | 'removed' | 'changed';
  previousValue: unknown;
  newValue: unknown;
}

const SHARED_APPLICABLE_ENTITY_CATEGORIES = [
  'UAE Mainland Juridical Persons (LLC, PJSC, PSC, Civil Company)',
  'Free Zone Persons & Qualifying Free Zone Persons (Art. 18, Decree-Law No. 47 of 2022)',
  'Natural Persons conducting Business in the UAE (Turnover > AED 1,000,000 per Cabinet Decision No. 49 of 2023)',
  'UAE Tax Groups registered under FTA EmaraTax',
];

const OFFICIAL_UAE_SOURCE_2025 =
  'VAT: Federal Decree-Law No. 8 of 2017, Cabinet Decision No. 52 of 2017 (amended by Cabinet Decision No. 100 of 2024), Cabinet Decisions No. 40 of 2017 & No. 49 of 2021 | Corporate Tax: Federal Decree-Law No. 47 of 2022, Cabinet Decision No. 116 of 2022, Ministerial Decision No. 73 of 2023, Cabinet Decision No. 75 of 2023';

const OFFICIAL_UAE_SOURCE_2024 =
  'VAT: Federal Decree-Law No. 8 of 2017, Cabinet Decision No. 52 of 2017, Cabinet Decisions No. 40 of 2017 & No. 49 of 2021 | Corporate Tax: Federal Decree-Law No. 47 of 2022, Cabinet Decision No. 116 of 2022, Ministerial Decision No. 73 of 2023, Cabinet Decision No. 75 of 2023';

export const UAE_TAX_RULES_REGISTRY: Record<string, UAETaxRuleSet> = {
  'UAE-TAX-2025.1': {
    version: 'UAE-TAX-2025.1',
    effectiveFrom: '2025-01-01',
    effectiveUntil: null,
    currency: 'AED',
    approvalStatus: 'active',
    officialSourceReference: OFFICIAL_UAE_SOURCE_2025,
    applicableEntityCategories: [...SHARED_APPLICABLE_ENTITY_CATEGORIES],
    lastUpdatedAt: '2025-01-01T00:00:00.000Z',
    createdBy: 'system@uaeaccounts.ae',
    approvedBy: 'system@uaeaccounts.ae',
    approvedAt: '2025-01-01T00:00:00.000Z',
    vat: {
      standardRate: 0.05,
      zeroRate: 0,
      mandatoryRegistrationThresholdAED: 375000,
      voluntaryRegistrationThresholdAED: 187500,
      deregistrationMandatoryThresholdAED: 187500,
      deregistrationVoluntaryThresholdAED: 375000,
      minMonthsBeforeVoluntaryDeregistration: 12,
      trnPattern: '^100\\d{12}$',
      trnRegex: /^100\d{12}$/,
      filingFrequencyDaysAfterPeriodEnd: 28,
      filingRequirements:
        'VAT 201 Return & tax remittance due within 28 calendar days after the end of the quarterly or monthly Tax Period via FTA EmaraTax.',
      penalties: {
        lateRegistrationAED: 10000,
        lateFilingFirstAED: 1000,
        lateFilingRepeatWithin24MonthsAED: 2000,
        lateDeregistrationMonthlyAED: 1000,
        lateDeregistrationMaxAED: 10000,
      },
    },
    corporateTax: {
      standardRatePercent: 9,
      zeroRateThresholdAED: 375000,
      smallBusinessReliefRevenueThresholdAED: 3000000,
      smallBusinessReliefEligibleUntil: '2026-12-31',
      entertainmentDeductiblePercent: 50,
      filingDeadlineMonthsAfterPeriodEnd: 9,
      filingRequirements:
        'Corporate Tax return and tax payable due within 9 months from the end of the relevant Tax Period via FTA EmaraTax.',
      nonDeductibleCategories: [
        'fines_and_penalties',
        'bribes_or_illicit_payments',
        'dividends_and_profit_distributions',
        'recoverable_input_vat',
        'personal_non_business_expenses',
        'donations_to_non_qualifying_public_benefit_entities',
      ],
      penalties: {
        lateRegistrationAED: 10000,
        lateFilingMonthlyFirst12MonthsAED: 500,
        lateFilingMonthlyFromMonth13AED: 1000,
        latePaymentAnnualPercent: 14,
      },
    },
  },
  'UAE-TAX-2024.1': {
    version: 'UAE-TAX-2024.1',
    effectiveFrom: '2024-01-01',
    effectiveUntil: '2024-12-31',
    currency: 'AED',
    approvalStatus: 'archived',
    officialSourceReference: OFFICIAL_UAE_SOURCE_2024,
    applicableEntityCategories: [...SHARED_APPLICABLE_ENTITY_CATEGORIES],
    lastUpdatedAt: '2024-01-01T00:00:00.000Z',
    createdBy: 'system@uaeaccounts.ae',
    approvedBy: 'system@uaeaccounts.ae',
    approvedAt: '2024-01-01T00:00:00.000Z',
    vat: {
      standardRate: 0.05,
      zeroRate: 0,
      mandatoryRegistrationThresholdAED: 375000,
      voluntaryRegistrationThresholdAED: 187500,
      deregistrationMandatoryThresholdAED: 187500,
      deregistrationVoluntaryThresholdAED: 375000,
      minMonthsBeforeVoluntaryDeregistration: 12,
      trnPattern: '^100\\d{12}$',
      trnRegex: /^100\d{12}$/,
      filingFrequencyDaysAfterPeriodEnd: 28,
      filingRequirements:
        'VAT 201 Return & tax remittance due within 28 calendar days after the end of the quarterly or monthly Tax Period via FTA EmaraTax.',
      penalties: {
        lateRegistrationAED: 10000,
        lateFilingFirstAED: 1000,
        lateFilingRepeatWithin24MonthsAED: 2000,
        lateDeregistrationMonthlyAED: 1000,
        lateDeregistrationMaxAED: 10000,
      },
    },
    corporateTax: {
      standardRatePercent: 9,
      zeroRateThresholdAED: 375000,
      smallBusinessReliefRevenueThresholdAED: 3000000,
      smallBusinessReliefEligibleUntil: '2026-12-31',
      entertainmentDeductiblePercent: 50,
      filingDeadlineMonthsAfterPeriodEnd: 9,
      filingRequirements:
        'Corporate Tax return and tax payable due within 9 months from the end of the relevant Tax Period via FTA EmaraTax.',
      nonDeductibleCategories: [
        'fines_and_penalties',
        'bribes_or_illicit_payments',
        'dividends_and_profit_distributions',
        'recoverable_input_vat',
        'personal_non_business_expenses',
        'donations_to_non_qualifying_public_benefit_entities',
      ],
      penalties: {
        lateRegistrationAED: 10000,
        lateFilingMonthlyFirst12MonthsAED: 500,
        lateFilingMonthlyFromMonth13AED: 1000,
        latePaymentAnnualPercent: 14,
      },
    },
  },
};

export let CURRENT_TAX_RULE_VERSION = 'UAE-TAX-2025.1';

/**
 * Validates BOTH JSON schema structure AND UAE FTA business logic cleanly without mutating user input.
 */
export function validateTaxRulePayloadComprehensive(
  rawPayload: unknown,
  meta?: { effectiveFrom?: string; effectiveUntil?: string | null; officialSourceReference?: string }
): TaxRuleValidationResult {
  const schemaErrors: string[] = [];
  const businessErrors: string[] = [];
  const businessWarnings: string[] = [];

  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return {
      schemaValid: false,
      businessValid: false,
      schemaErrors: ['Root payload must be a JSON object matching the UAE Tax Rules schema.'],
      businessErrors: [],
      businessWarnings: [],
    };
  }

  const parsed = taxRulePayloadSchema.safeParse(rawPayload);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      schemaErrors.push(`${issue.path.join('.') || 'root'}: ${issue.message}`);
    }
    return {
      schemaValid: false,
      businessValid: false,
      schemaErrors,
      businessErrors,
      businessWarnings,
    };
  }

  const p = parsed.data;

  // Logical & statutory consistency checks
  if (p.vat.voluntaryRegistrationThresholdAED >= p.vat.mandatoryRegistrationThresholdAED) {
    businessErrors.push(
      `vat.voluntaryRegistrationThresholdAED (${p.vat.voluntaryRegistrationThresholdAED}) must be strictly less than vat.mandatoryRegistrationThresholdAED (${p.vat.mandatoryRegistrationThresholdAED}).`
    );
  }
  if (p.vat.deregistrationMandatoryThresholdAED > p.vat.deregistrationVoluntaryThresholdAED) {
    businessErrors.push(
      `vat.deregistrationMandatoryThresholdAED (${p.vat.deregistrationMandatoryThresholdAED}) cannot exceed vat.deregistrationVoluntaryThresholdAED (${p.vat.deregistrationVoluntaryThresholdAED}).`
    );
  }
  if (p.vat.zeroRate > p.vat.standardRate) {
    businessErrors.push('vat.zeroRate cannot exceed vat.standardRate.');
  }

  // Test TRN regex against valid/invalid UAE FTA examples to catch double-escaped backslashes (^100\\d{12}$) immediately
  try {
    const rx = new RegExp(p.vat.trnPattern);
    if (!rx.test('100123456789012')) {
      businessErrors.push(
        `vat.trnPattern ("${p.vat.trnPattern}") does not match valid sample 15-digit UAE TRN "100123456789012" (verify regex escapes, e.g. "\\d" not double-escaped "\\\\d").`
      );
    }
    if (rx.test('200123456789012') || rx.test('12345')) {
      businessWarnings.push(
        `vat.trnPattern ("${p.vat.trnPattern}") accepts non-standard TRNs outside FTA 15-digit "100..." prefix.`
      );
    }
  } catch (err) {
    businessErrors.push(`Invalid vat.trnPattern regex: ${err instanceof Error ? err.message : 'Compile error'}`);
  }

  if (p.vat.penalties.lateFilingRepeatWithin24MonthsAED < p.vat.penalties.lateFilingFirstAED) {
    businessWarnings.push('vat.penalties.lateFilingRepeatWithin24MonthsAED is lower than lateFilingFirstAED.');
  }
  if (p.vat.penalties.lateDeregistrationMaxAED < p.vat.penalties.lateDeregistrationMonthlyAED) {
    businessErrors.push('vat.penalties.lateDeregistrationMaxAED cannot be less than lateDeregistrationMonthlyAED.');
  }

  if (meta?.effectiveFrom) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.effectiveFrom)) {
      businessErrors.push('effectiveFrom must use YYYY-MM-DD format.');
    }
    if (meta.effectiveUntil) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.effectiveUntil)) {
        businessErrors.push('effectiveUntil must use YYYY-MM-DD format.');
      } else if (meta.effectiveUntil < meta.effectiveFrom) {
        businessErrors.push('effectiveUntil cannot be earlier than effectiveFrom.');
      }
    }
  }
  if (meta?.officialSourceReference !== undefined && meta.officialSourceReference.trim().length < 10) {
    businessErrors.push('officialSourceReference must cite applicable UAE Federal Decree-Law / Cabinet Decision.');
  }

  // Flag deviations from baseline statutory UAE law for explicit Administrator verification
  if (p.vat.standardRate !== 0.05) {
    businessWarnings.push(
      `vat.standardRate (${(p.vat.standardRate * 100).toFixed(2)}%) differs from current UAE 5% statutory baseline (Federal Decree-Law No. 8 of 2017) — verify legislative amendment.`
    );
  }
  if (p.corporateTax.standardRatePercent !== 9) {
    businessWarnings.push(
      `corporateTax.standardRatePercent (${p.corporateTax.standardRatePercent}%) differs from current UAE 9% statutory baseline (Federal Decree-Law No. 47 of 2022) — verify legislative amendment.`
    );
  }
  if (p.corporateTax.zeroRateThresholdAED !== 375000) {
    businessWarnings.push(
      `corporateTax.zeroRateThresholdAED (${p.corporateTax.zeroRateThresholdAED.toLocaleString()} AED) differs from Cabinet Decision No. 116 of 2022 baseline (375,000 AED).`
    );
  }
  if (p.corporateTax.smallBusinessReliefRevenueThresholdAED !== 3000000) {
    businessWarnings.push(
      `corporateTax.smallBusinessReliefRevenueThresholdAED (${p.corporateTax.smallBusinessReliefRevenueThresholdAED.toLocaleString()} AED) differs from Ministerial Decision No. 73 of 2023 baseline (3,000,000 AED).`
    );
  }

  return {
    schemaValid: true,
    businessValid: businessErrors.length === 0,
    schemaErrors,
    businessErrors,
    businessWarnings,
    validatedPayload: p,
  };
}

function flattenForDiff(val: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (val === null || val === undefined || typeof val !== 'object' || Array.isArray(val)) {
    out[prefix || 'root'] = val;
    return out;
  }
  const entries = Object.entries(val as Record<string, unknown>);
  if (entries.length === 0 && prefix) {
    out[prefix] = val;
    return out;
  }
  for (const [k, v] of entries) {
    const nextKey = prefix ? `${prefix}.${k}` : k;
    flattenForDiff(v, nextKey, out);
  }
  return out;
}

export function computeTaxRuleDiff(prevObj: unknown, nextObj: unknown): TaxRuleFieldDiff[] {
  const flatA = flattenForDiff(prevObj);
  const flatB = flattenForDiff(nextObj);
  const allKeys = Array.from(new Set([...Object.keys(flatA), ...Object.keys(flatB)])).sort();
  const diffs: TaxRuleFieldDiff[] = [];

  for (const k of allKeys) {
    const hasA = k in flatA;
    const hasB = k in flatB;
    if (!hasA && hasB) {
      diffs.push({ path: k, changeType: 'added', previousValue: undefined, newValue: flatB[k] });
    } else if (hasA && !hasB) {
      diffs.push({ path: k, changeType: 'removed', previousValue: flatA[k], newValue: undefined });
    } else if (JSON.stringify(flatA[k]) !== JSON.stringify(flatB[k])) {
      diffs.push({ path: k, changeType: 'changed', previousValue: flatA[k], newValue: flatB[k] });
    }
  }
  return diffs;
}

export function serializeTaxRulePayload(rule: UAETaxRuleSet): UAETaxRulePayloadInput {
  return {
    currency: rule.currency,
    applicableEntityCategories: rule.applicableEntityCategories,
    vat: {
      standardRate: rule.vat.standardRate,
      zeroRate: rule.vat.zeroRate,
      mandatoryRegistrationThresholdAED: rule.vat.mandatoryRegistrationThresholdAED,
      voluntaryRegistrationThresholdAED: rule.vat.voluntaryRegistrationThresholdAED,
      deregistrationMandatoryThresholdAED: rule.vat.deregistrationMandatoryThresholdAED,
      deregistrationVoluntaryThresholdAED: rule.vat.deregistrationVoluntaryThresholdAED,
      minMonthsBeforeVoluntaryDeregistration: rule.vat.minMonthsBeforeVoluntaryDeregistration,
      trnPattern: rule.vat.trnPattern,
      filingFrequencyDaysAfterPeriodEnd: rule.vat.filingFrequencyDaysAfterPeriodEnd,
      filingRequirements: rule.vat.filingRequirements,
      penalties: rule.vat.penalties,
    },
    corporateTax: {
      standardRatePercent: rule.corporateTax.standardRatePercent,
      zeroRateThresholdAED: rule.corporateTax.zeroRateThresholdAED,
      smallBusinessReliefRevenueThresholdAED: rule.corporateTax.smallBusinessReliefRevenueThresholdAED,
      smallBusinessReliefEligibleUntil: rule.corporateTax.smallBusinessReliefEligibleUntil,
      entertainmentDeductiblePercent: rule.corporateTax.entertainmentDeductiblePercent,
      filingDeadlineMonthsAfterPeriodEnd: rule.corporateTax.filingDeadlineMonthsAfterPeriodEnd,
      filingRequirements: rule.corporateTax.filingRequirements,
      nonDeductibleCategories: rule.corporateTax.nonDeductibleCategories,
      penalties: rule.corporateTax.penalties,
    },
  };
}

export function toIsoDateOnly(val: unknown): string {
  if (!val) return '';
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  const s = String(val);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? s.slice(0, 10) : parsed.toISOString().slice(0, 10);
}

export function buildRuleSetFromDbRow(row: Record<string, any>): UAETaxRuleSet {
  const payload = taxRulePayloadSchema.parse(row.rules_payload);
  // Protect against legacy double-escaped "^100\\d{12}$" regex if encountered before DB migration
  const effectiveTrnPattern =
    payload.vat.trnPattern === '^100\\\\d{12}$' ? '^100\\d{12}$' : payload.vat.trnPattern;

  return {
    version: String(row.version),
    effectiveFrom: toIsoDateOnly(row.effective_from),
    effectiveUntil: row.effective_until ? toIsoDateOnly(row.effective_until) : null,
    currency: payload.currency,
    approvalStatus: row.approval_status as TaxRuleApprovalStatus,
    officialSourceReference: String(row.official_source_reference || OFFICIAL_UAE_SOURCE_2025),
    applicableEntityCategories: payload.applicableEntityCategories,
    lastUpdatedAt: row.updated_at || row.created_at,
    createdBy: row.created_by_email,
    approvedBy: row.approved_by_email ?? null,
    approvedAt: row.approved_at ?? null,
    vat: {
      ...payload.vat,
      trnPattern: effectiveTrnPattern,
      trnRegex: new RegExp(effectiveTrnPattern),
    },
    corporateTax: payload.corporateTax,
  };
}

/**
 * Syncs ONLY approved/active/archived versions into the live calculation registry.
 * Unapproved drafts, in_review, and rejected versions NEVER affect live calculations.
 */
export function syncTaxRuleRegistryFromDbRows(rows: Record<string, any>[]): void {
  const liveStatuses = new Set<TaxRuleApprovalStatus>(['active', 'archived', 'approved']);
  for (const row of rows) {
    try {
      const rule = buildRuleSetFromDbRow(row);
      if (!liveStatuses.has(rule.approvalStatus)) {
        delete UAE_TAX_RULES_REGISTRY[rule.version];
        continue;
      }
      UAE_TAX_RULES_REGISTRY[rule.version] = rule;
      if (row.is_active && rule.approvalStatus === 'active') {
        CURRENT_TAX_RULE_VERSION = rule.version;
      }
    } catch {
      // Ignore malformed rows safely so active registry remains intact
    }
  }
}

export function getRuleSetForDate(asOfDate: string): UAETaxRuleSet {
  const target = asOfDate.slice(0, 10);
  const eligible = Object.values(UAE_TAX_RULES_REGISTRY)
    .filter((r) => r.approvalStatus === 'active' || r.approvalStatus === 'archived' || r.approvalStatus === 'approved')
    .filter((r) => r.effectiveFrom <= target && (!r.effectiveUntil || target <= r.effectiveUntil))
    .sort((a, b) => {
      if (a.approvalStatus === 'active' && b.approvalStatus !== 'active') return -1;
      if (b.approvalStatus === 'active' && a.approvalStatus !== 'active') return 1;
      return b.effectiveFrom.localeCompare(a.effectiveFrom);
    });

  return eligible[0] || UAE_TAX_RULES_REGISTRY[CURRENT_TAX_RULE_VERSION];
}

export function getTaxRules(version?: string, asOfDate?: string): UAETaxRuleSet {
  if (version && UAE_TAX_RULES_REGISTRY[version]) {
    return UAE_TAX_RULES_REGISTRY[version];
  }
  if (asOfDate) {
    return getRuleSetForDate(asOfDate);
  }
  return UAE_TAX_RULES_REGISTRY[CURRENT_TAX_RULE_VERSION];
}

export function validateUAETRN(trn: string | undefined | null, version?: string, asOfDate?: string): { valid: boolean; reason?: string } {
  if (!trn || typeof trn !== 'string') {
    return { valid: false, reason: 'TRN is missing' };
  }
  const cleaned = trn.replace(/[\s-]/g, '');
  const rules = getTaxRules(version, asOfDate);
  if (!/^\d{15}$/.test(cleaned)) {
    return { valid: false, reason: 'UAE TRN must be exactly 15 numeric digits' };
  }
  if (!rules.vat.trnRegex.test(cleaned)) {
    return { valid: false, reason: `UAE FTA TRN must match ${rules.vat.trnPattern} under rule ${rules.version}` };
  }
  return { valid: true };
}

export function evaluateVATEligibility(params: {
  trailing12MonthsTaxableTurnoverAED: number;
  expectedNext30DaysTaxableTurnoverAED: number;
  ruleVersion?: string;
  taxPeriodDate?: string;
}) {
  const rules = getTaxRules(params.ruleVersion, params.taxPeriodDate);
  const maxRelevant = Math.max(
    params.trailing12MonthsTaxableTurnoverAED,
    params.expectedNext30DaysTaxableTurnoverAED
  );

  let eligibility: 'MANDATORY' | 'VOLUNTARY' | 'NOT_ELIGIBLE' = 'NOT_ELIGIBLE';
  let rationale = '';

  if (maxRelevant >= rules.vat.mandatoryRegistrationThresholdAED) {
    eligibility = 'MANDATORY';
    rationale = `Taxable supplies (${maxRelevant.toLocaleString()} AED) meet or exceed the mandatory threshold of ${rules.vat.mandatoryRegistrationThresholdAED.toLocaleString()} AED under rule ${rules.version}.`;
  } else if (maxRelevant >= rules.vat.voluntaryRegistrationThresholdAED) {
    eligibility = 'VOLUNTARY';
    rationale = `Taxable supplies (${maxRelevant.toLocaleString()} AED) meet or exceed the voluntary threshold of ${rules.vat.voluntaryRegistrationThresholdAED.toLocaleString()} AED but are below the mandatory threshold of ${rules.vat.mandatoryRegistrationThresholdAED.toLocaleString()} AED under rule ${rules.version}.`;
  } else {
    rationale = `Taxable supplies (${maxRelevant.toLocaleString()} AED) are below the voluntary threshold of ${rules.vat.voluntaryRegistrationThresholdAED.toLocaleString()} AED under rule ${rules.version}.`;
  }

  return {
    eligibility,
    rationale,
    ruleVersion: rules.version,
    mandatoryThresholdAED: rules.vat.mandatoryRegistrationThresholdAED,
    voluntaryThresholdAED: rules.vat.voluntaryRegistrationThresholdAED,
    standardVatRate: rules.vat.standardRate,
  };
}

export function calculateCorporateTax(params: {
  accountingProfitAED: number;
  annualRevenueAED: number;
  nonDeductibleAddBacksAED?: number;
  entertainmentExpensesAED?: number;
  exemptIncomeAED?: number;
  taxPeriodEnd: string;
  electSmallBusinessRelief?: boolean;
  ruleVersion?: string;
}) {
  const rules = getTaxRules(params.ruleVersion, params.taxPeriodEnd);
  const nonDeductibleAddBacks = Math.max(0, params.nonDeductibleAddBacksAED || 0);
  const entertainmentDisallowed =
    Math.max(0, params.entertainmentExpensesAED || 0) * (1 - rules.corporateTax.entertainmentDeductiblePercent / 100);
  const exemptIncome = Math.max(0, params.exemptIncomeAED || 0);

  const adjustedTaxableIncomeAED = Math.max(
    0,
    params.accountingProfitAED + nonDeductibleAddBacks + entertainmentDisallowed - exemptIncome
  );

  const sbrEligibleByRevenue =
    params.annualRevenueAED <= rules.corporateTax.smallBusinessReliefRevenueThresholdAED &&
    params.taxPeriodEnd <= rules.corporateTax.smallBusinessReliefEligibleUntil;

  if (params.electSmallBusinessRelief && sbrEligibleByRevenue) {
    return {
      ruleVersion: rules.version,
      adjustedTaxableIncomeAED,
      entertainmentDisallowedAED: entertainmentDisallowed,
      zeroBracketTaxableAED: adjustedTaxableIncomeAED,
      standardBracketTaxableAED: 0,
      corporateTaxPayableAED: 0,
      smallBusinessReliefApplied: true,
      sbrEligibleByRevenue,
      effectiveTaxRatePercent: 0,
    };
  }

  const zeroBracketTaxableAED = Math.min(adjustedTaxableIncomeAED, rules.corporateTax.zeroRateThresholdAED);
  const standardBracketTaxableAED = Math.max(0, adjustedTaxableIncomeAED - rules.corporateTax.zeroRateThresholdAED);
  const corporateTaxPayableAED = Number(
    (standardBracketTaxableAED * (rules.corporateTax.standardRatePercent / 100)).toFixed(2)
  );
  const effectiveTaxRatePercent =
    adjustedTaxableIncomeAED > 0
      ? Number(((corporateTaxPayableAED / adjustedTaxableIncomeAED) * 100).toFixed(2))
      : 0;

  return {
    ruleVersion: rules.version,
    adjustedTaxableIncomeAED,
    entertainmentDisallowedAED: entertainmentDisallowed,
    zeroBracketTaxableAED,
    standardBracketTaxableAED,
    corporateTaxPayableAED,
    smallBusinessReliefApplied: false,
    sbrEligibleByRevenue,
    effectiveTaxRatePercent,
  };
}
