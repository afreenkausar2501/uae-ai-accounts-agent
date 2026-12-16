import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AuditBackupPage } from '../pages/AuditBackupPage';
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

const mockRule = {
  id: 'rule-2025',
  version: 'UAE-TAX-2025.1',
  effectiveFrom: '2025-01-01',
  effectiveUntil: null,
  currency: 'AED',
  rulesPayload: {
    currency: 'AED',
    applicableEntityCategories: ['UAE Mainland LLC'],
    vat: { standardRate: 0.05 },
    corporateTax: { standardRatePercent: 9 },
  },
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

describe('AuditBackupPage', () => {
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

  it('displays verified Supabase PostgreSQL & Storage status, creates a backup, and validates tax rule JSON syntax', async () => {
    (api.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: {
        backup: {
          id: 'bkp-new',
          backupCode: 'BKP-20261216-ABC123',
          fileName: 'uae-accounts-supabase-backup-test.json',
          sizeBytes: 4096,
          checksumSha256: 'a'.repeat(64),
          backupStatus: 'completed',
          databaseProvider: 'supabase-postgresql',
          storageProvider: 'supabase-storage',
          storageBucket: 'database-backups',
          storagePath: 'backups/uae-accounts-supabase-backup-test.json',
          backupVersion: '2.0',
          collectionsExported: 32,
          totalRows: 12,
          tableCounts: {},
          createdByEmail: 'admin@uaeaccounts.ae',
          createdAt: '2026-12-16T06:10:00Z',
        },
      },
    });

    render(<AuditBackupPage />);

    expect(await screen.findByText(/Primary Database: Supabase PostgreSQL/i)).toBeTruthy();
    expect(screen.getByText(/Backup Storage: Supabase Storage/i)).toBeTruthy();
    expect(screen.getAllByText(/database-backups/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/CREATE_DATABASE_BACKUP/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Create Database Backup Now/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/system/backups');
    });

    // Open New Draft Tax Rule editor & test real-time JSON validation
    fireEvent.click(screen.getByRole('button', { name: /New Draft Version/i }));
    const textareas = document.querySelectorAll('textarea');
    expect(textareas.length).toBe(1);
    fireEvent.change(textareas[0], { target: { value: '{ invalid json' } });
    expect(await screen.findByText(/JSON Error:/i)).toBeTruthy();
  });
});
