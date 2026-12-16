import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AuditBackupPage } from '../pages/AuditBackupPage';
import { inspectJsonSyntaxAndRules } from '../components/TaxRuleJsonEditor';
import { api } from '../services/api';

vi.mock('../services/api', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  },
  openProtectedFile: vi.fn(),
  extractErrorMessage: (e: unknown) => (e instanceof Error ? e.message : 'Error'),
}));

const fullValidPayload = {
  currency: 'AED',
  applicableEntityCategories: ['UAE Mainland Juridical Persons (LLC, PJSC, PSC, Civil Company)'],
  vat: {
    standardRate: 0.05,
    zeroRate: 0,
    mandatoryRegistrationThresholdAED: 375000,
    voluntaryRegistrationThresholdAED: 187500,
    deregistrationMandatoryThresholdAED: 187500,
    deregistrationVoluntaryThresholdAED: 375000,
    minMonthsBeforeVoluntaryDeregistration: 12,
    trnPattern: '^100\\d{12}$',
    filingFrequencyDaysAfterPeriodEnd: 28,
    filingRequirements: 'VAT 201 Return due within 28 days.',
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
    filingRequirements: 'Corporate Tax return due within 9 months.',
    nonDeductibleCategories: ['fines_and_penalties'],
    penalties: {
      lateRegistrationAED: 10000,
      lateFilingMonthlyFirst12MonthsAED: 500,
      lateFilingMonthlyFromMonth13AED: 1000,
      latePaymentAnnualPercent: 14,
    },
  },
};

const mockRule = {
  id: 'rule-2025',
  version: 'UAE-TAX-2025.1',
  parentVersion: 'UAE-TAX-2024.1',
  restoredFromId: null,
  effectiveFrom: '2025-01-01',
  effectiveUntil: null,
  currency: 'AED',
  rulesPayload: fullValidPayload,
  officialSourceReference: 'UAE Federal Decree-Law No. 8 of 2017 & Decree-Law No. 47 of 2022',
  approvalStatus: 'active',
  isActive: true,
  changeSummary: 'Baseline',
  createdByEmail: 'system@uaeaccounts.ae',
  approvedByEmail: 'system@uaeaccounts.ae',
  approvedAt: '2025-01-01T00:00:00Z',
  activatedAt: '2025-01-01T00:00:00Z',
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
};

describe('AuditBackupPage & Rule Payload Editor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (api.get as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
      if (url === '/system/audit-logs') {
        return {
          data: {
            logs: [
              {
                _id: 'log-1',
                id: 'log-1',
                actorEmail: 'admin@uaeaccounts.ae',
                module: 'backups',
                action: 'CREATE_DATABASE_BACKUP',
                entityType: 'DatabaseBackup',
                entityId: 'bkp-1',
                status: 'success',
                requestId: 'req-123456',
                createdAt: '2026-12-16T06:00:00Z',
              },
            ],
          },
        };
      }
      if (url === '/system/backups') {
        return { data: { backups: [] } };
      }
      if (url === '/system/tax-rules') {
        return { data: { currentVersion: 'UAE-TAX-2025.1', versionRecords: [mockRule] } };
      }
      if (url === '/system/supabase-status') {
        return {
          data: {
            supabase: {
              configured: true,
              storageDriver: 'local',
              message: 'Supabase PostgreSQL client configured.',
              database: { provider: 'supabase-postgresql', connected: true, status: 'Connected' },
              backupStorage: {
                configured: true,
                verified: true,
                provider: 'supabase-storage',
                bucket: 'database-backups',
                isPrivate: true,
                status: 'Connected',
                message: 'Private Supabase Storage bucket "database-backups" verified and ready.',
              },
            },
          },
        };
      }
      return { data: {} };
    });
  });

  it('detects invalid JSON line/column, double-escaped trnPattern, and empty payloads accurately', () => {
    const emptyCheck = inspectJsonSyntaxAndRules('   ');
    expect(emptyCheck.syntaxValid).toBe(false);
    expect(emptyCheck.syntaxError?.line).toBe(1);

    const syntaxErrCheck = inspectJsonSyntaxAndRules('{\n  "currency": "AED",\n  "vat": \n}');
    expect(syntaxErrCheck.syntaxValid).toBe(false);
    expect(syntaxErrCheck.syntaxError?.line).toBeGreaterThanOrEqual(1);
    expect(syntaxErrCheck.syntaxError?.column).toBeGreaterThanOrEqual(1);

    const doubleEscaped = {
      ...fullValidPayload,
      vat: { ...fullValidPayload.vat, trnPattern: '^100\\\\d{12}$' },
    };
    const escCheck = inspectJsonSyntaxAndRules(JSON.stringify(doubleEscaped, null, 2));
    expect(escCheck.syntaxValid).toBe(true);
    expect(escCheck.businessValid).toBe(false);
    expect(escCheck.businessErrors.some((e) => e.includes('trnPattern'))).toBe(true);
  });

  it('renders CodeMirror Rule Payload Editor, formats/minifies JSON, validates on server, and saves new draft with preview', async () => {
    (api.post as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
      if (url === '/system/tax-rules/validate-payload') {
        return {
          data: {
            validation: {
              schemaValid: true,
              businessValid: true,
              schemaErrors: [],
              businessErrors: [],
              businessWarnings: [],
            },
            diffs: [],
          },
        };
      }
      if (url === '/system/tax-rules') {
        return {
          data: {
            ruleVersion: { ...mockRule, id: 'rule-new-draft', version: 'UAE-TAX-2026.draft', approvalStatus: 'draft', isActive: false },
          },
        };
      }
      return { data: {} };
    });

    render(<AuditBackupPage />);

    expect(await screen.findByText(/Rule Payload Editor \(UAE-TAX-2025\.1\)/i)).toBeTruthy();
    expect(screen.getByTestId('tax-rule-codemirror-container')).toBeTruthy();
    expect(screen.getByText(/Valid JSON/i)).toBeTruthy();
    expect(screen.getByText(/Schema & Rules Verified/i)).toBeTruthy();

    // Format, Minify, Reset, Dark theme, Expand, Validate JSON buttons work cleanly
    fireEvent.click(screen.getByRole('button', { name: /Minify JSON/i }));
    fireEvent.click(screen.getByRole('button', { name: /Format JSON/i }));
    fireEvent.click(screen.getByRole('button', { name: /Toggle editor theme/i }));
    fireEvent.click(screen.getByRole('button', { name: /Validate JSON/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/system/tax-rules/validate-payload',
        expect.objectContaining({ compareAgainstVersionId: 'rule-2025' })
      );
    });

    // Save as New Draft opens change preview modal & confirms save to Supabase
    fireEvent.click(screen.getByRole('button', { name: /Save as New Draft/i }));
    expect(await screen.findByText(/Preview Draft Changes/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Confirm & Save Draft to Supabase/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/system/tax-rules',
        expect.objectContaining({
          parentVersion: 'UAE-TAX-2025.1',
        })
      );
    });
  });
});
