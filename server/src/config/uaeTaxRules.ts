import { z } from 'zod';

/**
 * Versioned & Configurable UAE Tax Rules
 * Official Sources:
 * - VAT: UAE Federal Decree-Law No. 8 of 2017 on Value Added Tax; Cabinet Decision No. 52 of 2017 (as amended, incl. Cabinet Decision No. 100 of 2024); Cabinet Decisions No. 40 of 2017 & No. 49 of 2021
 * - Corporate Tax: UAE Federal Decree-Law No. 47 of 2022 on the Taxation of Corporations and Businesses; Cabinet Decision No. 116 of 2022; Ministerial Decision No. 73 of 2023; Cabinet Decision No. 75 of 2023
 *
 * NOTE: Every tax calculation stores `ruleVersion` and `taxPeriod` for audit traceability.
 * Historical tax rules are never silently overwritten; draft edits require review & Admin approval before activation.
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
  currency: z.literal('AED').default('AED'),
  applicableEntityCategories: z.array(z.string().min(2)).min(1),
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
          // Validate compilable regex string without throwing at runtime
          new RegExp(pattern);
          return true;
        } catch {
          return false;
        }
      }, 'trnPattern must be a valid regular expression'),
    filingFrequencyDaysAfterPeriodEnd: z.number().int().positive(),
    filingRequirements: z.string().min(5),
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
    smallBusinessReliefEligibleUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    entertainmentDeductiblePercent: z.number().min(0).max(100),
    filingDeadlineMonthsAfterPeriodEnd: z.number().int().positive(),
    filingRequirements: z.string().min(5),
    nonDeductibleCategories: z.array(z.string().min(2)).min(1),
    penalties: z.object({
      lateRegistrationAED: z.number().nonnegative(),
      lateFilingMonthlyFirst12MonthsAED: z.number().nonnegative(),
      lateFilingMonthlyFromMonth13AED: z.number().nonnegative(),
      latePaymentAnnualPercent: z.number().min(0).max(100),
    }),
  }),
});

export type UAETaxRulePayloadInput = z.infer<typeof taxRulePayloadSchema>;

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
      filingRequirements: 'VAT 201 Return & tax remittance due within 28 calendar days after the end of the quarterly or monthly Tax Period via FTA EmaraTax.',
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
      filingRequirements: 'Corporate Tax return and tax payable due within 9 months from the end of the relevant Tax Period via FTA EmaraTax.',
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
      filingRequirements: 'VAT 201 Return & tax remittance due within 28 calendar days after the end of the quarterly or monthly Tax Period via FTA EmaraTax.',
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
      filingRequirements: 'Corporate Tax return and tax payable due within 9 months from the end of the relevant Tax Period via FTA EmaraTax.',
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

export function buildRuleSetFromDbRow(row: Record<string, any>): UAETaxRuleSet {
  const payload = taxRulePayloadSchema.parse(row.rules_payload);
  return {
    version: String(row.version),
    effectiveFrom: String(row.effective_from).slice(0, 10),
    effectiveUntil: row.effective_until ? String(row.effective_until).slice(0, 10) : null,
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
      trnRegex: new RegExp(payload.vat.trnPattern),
    },
    corporateTax: payload.corporateTax,
  };
}

export function syncTaxRuleRegistryFromDbRows(rows: Record<string, any>[]): void {
  for (const row of rows) {
    try {
      const rule = buildRuleSetFromDbRow(row);
      UAE_TAX_RULES_REGISTRY[rule.version] = rule;
      if (row.is_active && row.approval_status === 'active') {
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
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));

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

export function validateUAETRN(trn: string | undefined | null, version?: string): { valid: boolean; reason?: string } {
  if (!trn || typeof trn !== 'string') {
    return { valid: false, reason: 'TRN is missing' };
  }
  const cleaned = trn.replace(/[\s-]/g, '');
  const rules = getTaxRules(version);
  if (!/^\d{15}$/.test(cleaned)) {
    return { valid: false, reason: 'UAE TRN must be exactly 15 numeric digits' };
  }
  if (!rules.vat.trnRegex.test(cleaned)) {
    return { valid: false, reason: 'Standard UAE FTA TRN starts with 100 followed by 12 digits' };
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
