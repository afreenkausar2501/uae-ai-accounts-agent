/**
 * Versioned & Configurable UAE Tax Rules
 * Sources:
 * - VAT: UAE Federal Decree-Law No. 8 of 2017 on Value Added Tax & Cabinet Decision No. 52 of 2017 (and amendments)
 * - Corporate Tax: UAE Federal Decree-Law No. 47 of 2022 on the Taxation of Corporations and Businesses
 * - Small Business Relief: Ministerial Decision No. 73 of 2023
 *
 * NOTE: Every tax calculation stores `ruleVersion` and `taxPeriod` for audit traceability.
 * Human/Admin review and approval is mandatory before external filing or legal submission.
 */

export interface UAETaxRuleSet {
  version: string;
  effectiveFrom: string;
  currency: 'AED';
  vat: {
    standardRate: number;
    zeroRate: number;
    mandatoryRegistrationThresholdAED: number;
    voluntaryRegistrationThresholdAED: number;
    deregistrationMandatoryThresholdAED: number;
    deregistrationVoluntaryThresholdAED: number;
    minMonthsBeforeVoluntaryDeregistration: number;
    trnRegex: RegExp;
    filingFrequencyDaysAfterPeriodEnd: number;
  };
  corporateTax: {
    standardRatePercent: number;
    zeroRateThresholdAED: number;
    smallBusinessReliefRevenueThresholdAED: number;
    smallBusinessReliefEligibleUntil: string;
    entertainmentDeductiblePercent: number;
    filingDeadlineMonthsAfterPeriodEnd: number;
    nonDeductibleCategories: string[];
  };
}

export const UAE_TAX_RULES_REGISTRY: Record<string, UAETaxRuleSet> = {
  'UAE-TAX-2025.1': {
    version: 'UAE-TAX-2025.1',
    effectiveFrom: '2025-01-01',
    currency: 'AED',
    vat: {
      standardRate: 0.05,
      zeroRate: 0,
      mandatoryRegistrationThresholdAED: 375000,
      voluntaryRegistrationThresholdAED: 187500,
      deregistrationMandatoryThresholdAED: 187500,
      deregistrationVoluntaryThresholdAED: 375000,
      minMonthsBeforeVoluntaryDeregistration: 12,
      trnRegex: /^100\d{12}$/,
      filingFrequencyDaysAfterPeriodEnd: 28,
    },
    corporateTax: {
      standardRatePercent: 9,
      zeroRateThresholdAED: 375000,
      smallBusinessReliefRevenueThresholdAED: 3000000,
      smallBusinessReliefEligibleUntil: '2026-12-31',
      entertainmentDeductiblePercent: 50,
      filingDeadlineMonthsAfterPeriodEnd: 9,
      nonDeductibleCategories: [
        'fines_and_penalties',
        'bribes_or_illicit_payments',
        'dividends_and_profit_distributions',
        'recoverable_input_vat',
        'personal_non_business_expenses',
        'donations_to_non_qualifying_public_benefit_entities',
      ],
    },
  },
  'UAE-TAX-2024.1': {
    version: 'UAE-TAX-2024.1',
    effectiveFrom: '2024-01-01',
    currency: 'AED',
    vat: {
      standardRate: 0.05,
      zeroRate: 0,
      mandatoryRegistrationThresholdAED: 375000,
      voluntaryRegistrationThresholdAED: 187500,
      deregistrationMandatoryThresholdAED: 187500,
      deregistrationVoluntaryThresholdAED: 375000,
      minMonthsBeforeVoluntaryDeregistration: 12,
      trnRegex: /^100\d{12}$/,
      filingFrequencyDaysAfterPeriodEnd: 28,
    },
    corporateTax: {
      standardRatePercent: 9,
      zeroRateThresholdAED: 375000,
      smallBusinessReliefRevenueThresholdAED: 3000000,
      smallBusinessReliefEligibleUntil: '2026-12-31',
      entertainmentDeductiblePercent: 50,
      filingDeadlineMonthsAfterPeriodEnd: 9,
      nonDeductibleCategories: [
        'fines_and_penalties',
        'bribes_or_illicit_payments',
        'dividends_and_profit_distributions',
        'recoverable_input_vat',
        'personal_non_business_expenses',
        'donations_to_non_qualifying_public_benefit_entities',
      ],
    },
  },
};

export const CURRENT_TAX_RULE_VERSION = 'UAE-TAX-2025.1';

export function getTaxRules(version: string = CURRENT_TAX_RULE_VERSION): UAETaxRuleSet {
  return UAE_TAX_RULES_REGISTRY[version] || UAE_TAX_RULES_REGISTRY[CURRENT_TAX_RULE_VERSION];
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
}) {
  const rules = getTaxRules(params.ruleVersion);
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
  const rules = getTaxRules(params.ruleVersion);
  const nonDeductibleAddBacks = Math.max(0, params.nonDeductibleAddBacksAED || 0);
  const entertainmentDisallowed = Math.max(0, params.entertainmentExpensesAED || 0) * (1 - rules.corporateTax.entertainmentDeductiblePercent / 100);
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
