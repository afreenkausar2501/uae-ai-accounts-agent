import { describe, expect, it } from 'vitest';
import {
  calculateCorporateTax,
  evaluateVATEligibility,
  validateUAETRN,
} from '../config/uaeTaxRules';

describe('UAE Versioned Tax Rules Engine', () => {
  it('validates 15-digit UAE TRN format starting with 100', () => {
    expect(validateUAETRN('100123456789012').valid).toBe(true);
    expect(validateUAETRN('12345').valid).toBe(false);
    expect(validateUAETRN('200123456789012').valid).toBe(false);
  });

  it('evaluates UAE VAT registration thresholds accurately', () => {
    expect(
      evaluateVATEligibility({
        trailing12MonthsTaxableTurnoverAED: 400000,
        expectedNext30DaysTaxableTurnoverAED: 0,
      }).eligibility
    ).toBe('MANDATORY');

    expect(
      evaluateVATEligibility({
        trailing12MonthsTaxableTurnoverAED: 200000,
        expectedNext30DaysTaxableTurnoverAED: 0,
      }).eligibility
    ).toBe('VOLUNTARY');

    expect(
      evaluateVATEligibility({
        trailing12MonthsTaxableTurnoverAED: 100000,
        expectedNext30DaysTaxableTurnoverAED: 50000,
      }).eligibility
    ).toBe('NOT_ELIGIBLE');
  });

  it('calculates UAE Corporate Tax with 0% up to 375k, 9% above, and 50% entertainment disallowance', () => {
    const res = calculateCorporateTax({
      accountingProfitAED: 500000,
      annualRevenueAED: 4000000,
      nonDeductibleAddBacksAED: 10000,
      entertainmentExpensesAED: 20000,
      taxPeriodEnd: '2025-12-31',
    });

    // 500,000 + 10,000 + 10,000 (50% of 20k) = 520,000 taxable
    // (520,000 - 375,000) * 9% = 145,000 * 0.09 = 13,050 AED
    expect(res.adjustedTaxableIncomeAED).toBe(520000);
    expect(res.corporateTaxPayableAED).toBe(13050);
    expect(res.ruleVersion).toBe('UAE-TAX-2025.1');
  });

  it('applies Small Business Relief when revenue <= 3M AED and elected', () => {
    const res = calculateCorporateTax({
      accountingProfitAED: 600000,
      annualRevenueAED: 2500000,
      taxPeriodEnd: '2025-12-31',
      electSmallBusinessRelief: true,
    });
    expect(res.smallBusinessReliefApplied).toBe(true);
    expect(res.corporateTaxPayableAED).toBe(0);
  });
});
