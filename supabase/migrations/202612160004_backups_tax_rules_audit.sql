-- Migration 0004: Database Backups Metadata, Versioned UAE Tax Rules, Immutable Audit Trail & Private Backup Bucket

-- 1. database_backups table
CREATE TABLE IF NOT EXISTS public.database_backups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_code VARCHAR(64) NOT NULL UNIQUE,
  file_name VARCHAR(255) NOT NULL UNIQUE,
  file_size BIGINT NOT NULL CHECK (file_size >= 0),
  checksum_sha256 VARCHAR(64) NOT NULL,
  backup_status VARCHAR(32) NOT NULL DEFAULT 'uploading' CHECK (
    backup_status IN ('uploading', 'completed', 'failed', 'verified', 'verification_failed')
  ),
  database_provider VARCHAR(64) NOT NULL DEFAULT 'supabase-postgresql',
  storage_provider VARCHAR(64) NOT NULL DEFAULT 'supabase-storage',
  storage_bucket VARCHAR(128) NOT NULL DEFAULT 'database-backups',
  storage_path TEXT NOT NULL,
  backup_version VARCHAR(32) NOT NULL DEFAULT '2.0',
  table_count INTEGER NOT NULL DEFAULT 0,
  total_rows INTEGER NOT NULL DEFAULT 0,
  table_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  created_by_email VARCHAR(255) NOT NULL,
  verified_at TIMESTAMPTZ,
  last_restored_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_database_backups_created ON public.database_backups(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_database_backups_status ON public.database_backups(backup_status);

-- 2. tax_rule_versions table
CREATE TABLE IF NOT EXISTS public.tax_rule_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version VARCHAR(64) NOT NULL UNIQUE,
  effective_from DATE NOT NULL,
  effective_until DATE,
  currency VARCHAR(8) NOT NULL DEFAULT 'AED',
  rules_payload JSONB NOT NULL,
  official_source_reference TEXT NOT NULL,
  approval_status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (
    approval_status IN ('draft', 'in_review', 'approved', 'active', 'archived', 'rejected')
  ),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  change_summary TEXT,
  created_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  created_by_email VARCHAR(255) NOT NULL,
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_by_email VARCHAR(255),
  approved_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tax_rule_versions_single_active
  ON public.tax_rule_versions(is_active)
  WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_tax_rule_versions_dates ON public.tax_rule_versions(effective_from DESC, effective_until);

-- Seed verified historical (UAE-TAX-2024.1) and active (UAE-TAX-2025.1) rule versions cleanly
INSERT INTO public.tax_rule_versions (
  version, effective_from, effective_until, currency, rules_payload, official_source_reference,
  approval_status, is_active, change_summary, created_by_email, approved_by_email, approved_at, activated_at
)
VALUES
  (
    'UAE-TAX-2025.1',
    '2025-01-01',
    NULL,
    'AED',
    '{
      "currency": "AED",
      "applicableEntityCategories": [
        "UAE Mainland Juridical Persons (LLC, PJSC, PSC, Civil Company)",
        "Free Zone Persons & Qualifying Free Zone Persons (Art. 18, Decree-Law No. 47 of 2022)",
        "Natural Persons conducting Business in the UAE (Turnover > AED 1,000,000 per Cabinet Decision No. 49 of 2023)",
        "UAE Tax Groups registered under FTA EmaraTax"
      ],
      "vat": {
        "standardRate": 0.05,
        "zeroRate": 0,
        "mandatoryRegistrationThresholdAED": 375000,
        "voluntaryRegistrationThresholdAED": 187500,
        "deregistrationMandatoryThresholdAED": 187500,
        "deregistrationVoluntaryThresholdAED": 375000,
        "minMonthsBeforeVoluntaryDeregistration": 12,
        "trnPattern": "^100\\\\d{12}$",
        "filingFrequencyDaysAfterPeriodEnd": 28,
        "filingRequirements": "VAT 201 Return & tax remittance due within 28 calendar days after the end of the quarterly or monthly Tax Period via FTA EmaraTax.",
        "penalties": {
          "lateRegistrationAED": 10000,
          "lateFilingFirstAED": 1000,
          "lateFilingRepeatWithin24MonthsAED": 2000,
          "lateDeregistrationMonthlyAED": 1000,
          "lateDeregistrationMaxAED": 10000
        }
      },
      "corporateTax": {
        "standardRatePercent": 9,
        "zeroRateThresholdAED": 375000,
        "smallBusinessReliefRevenueThresholdAED": 3000000,
        "smallBusinessReliefEligibleUntil": "2026-12-31",
        "entertainmentDeductiblePercent": 50,
        "filingDeadlineMonthsAfterPeriodEnd": 9,
        "filingRequirements": "Corporate Tax return and tax payable due within 9 months from the end of the relevant Tax Period via FTA EmaraTax.",
        "nonDeductibleCategories": [
          "fines_and_penalties",
          "bribes_or_illicit_payments",
          "dividends_and_profit_distributions",
          "recoverable_input_vat",
          "personal_non_business_expenses",
          "donations_to_non_qualifying_public_benefit_entities"
        ],
        "penalties": {
          "lateRegistrationAED": 10000,
          "lateFilingMonthlyFirst12MonthsAED": 500,
          "lateFilingMonthlyFromMonth13AED": 1000,
          "latePaymentAnnualPercent": 14
        }
      }
    }'::jsonb,
    'VAT: Federal Decree-Law No. 8 of 2017, Cabinet Decision No. 52 of 2017 (amended by Cabinet Decision No. 100 of 2024), Cabinet Decisions No. 40 of 2017 & No. 49 of 2021 | Corporate Tax: Federal Decree-Law No. 47 of 2022, Cabinet Decision No. 116 of 2022, Ministerial Decision No. 73 of 2023, Cabinet Decision No. 75 of 2023',
    'active',
    TRUE,
    'Verified UAE FTA 2025 baseline rules with statutory VAT/CT thresholds, filing cycles, and administrative penalties.',
    'system@uaeaccounts.ae',
    'system@uaeaccounts.ae',
    '2025-01-01T00:00:00Z',
    '2025-01-01T00:00:00Z'
  ),
  (
    'UAE-TAX-2024.1',
    '2024-01-01',
    '2024-12-31',
    'AED',
    '{
      "currency": "AED",
      "applicableEntityCategories": [
        "UAE Mainland Juridical Persons (LLC, PJSC, PSC, Civil Company)",
        "Free Zone Persons & Qualifying Free Zone Persons (Art. 18, Decree-Law No. 47 of 2022)",
        "Natural Persons conducting Business in the UAE (Turnover > AED 1,000,000 per Cabinet Decision No. 49 of 2023)",
        "UAE Tax Groups registered under FTA EmaraTax"
      ],
      "vat": {
        "standardRate": 0.05,
        "zeroRate": 0,
        "mandatoryRegistrationThresholdAED": 375000,
        "voluntaryRegistrationThresholdAED": 187500,
        "deregistrationMandatoryThresholdAED": 187500,
        "deregistrationVoluntaryThresholdAED": 375000,
        "minMonthsBeforeVoluntaryDeregistration": 12,
        "trnPattern": "^100\\\\d{12}$",
        "filingFrequencyDaysAfterPeriodEnd": 28,
        "filingRequirements": "VAT 201 Return & tax remittance due within 28 calendar days after the end of the quarterly or monthly Tax Period via FTA EmaraTax.",
        "penalties": {
          "lateRegistrationAED": 10000,
          "lateFilingFirstAED": 1000,
          "lateFilingRepeatWithin24MonthsAED": 2000,
          "lateDeregistrationMonthlyAED": 1000,
          "lateDeregistrationMaxAED": 10000
        }
      },
      "corporateTax": {
        "standardRatePercent": 9,
        "zeroRateThresholdAED": 375000,
        "smallBusinessReliefRevenueThresholdAED": 3000000,
        "smallBusinessReliefEligibleUntil": "2026-12-31",
        "entertainmentDeductiblePercent": 50,
        "filingDeadlineMonthsAfterPeriodEnd": 9,
        "filingRequirements": "Corporate Tax return and tax payable due within 9 months from the end of the relevant Tax Period via FTA EmaraTax.",
        "nonDeductibleCategories": [
          "fines_and_penalties",
          "bribes_or_illicit_payments",
          "dividends_and_profit_distributions",
          "recoverable_input_vat",
          "personal_non_business_expenses",
          "donations_to_non_qualifying_public_benefit_entities"
        ],
        "penalties": {
          "lateRegistrationAED": 10000,
          "lateFilingMonthlyFirst12MonthsAED": 500,
          "lateFilingMonthlyFromMonth13AED": 1000,
          "latePaymentAnnualPercent": 14
        }
      }
    }'::jsonb,
    'VAT: Federal Decree-Law No. 8 of 2017, Cabinet Decision No. 52 of 2017, Cabinet Decisions No. 40 of 2017 & No. 49 of 2021 | Corporate Tax: Federal Decree-Law No. 47 of 2022, Cabinet Decision No. 116 of 2022, Ministerial Decision No. 73 of 2023, Cabinet Decision No. 75 of 2023',
    'archived',
    FALSE,
    'Historical FY 2024 UAE VAT & Corporate Tax rule set preserved for prior-period assessments.',
    'system@uaeaccounts.ae',
    'system@uaeaccounts.ae',
    '2024-01-01T00:00:00Z',
    '2024-01-01T00:00:00Z'
  )
ON CONFLICT (version) DO NOTHING;

-- 3. Enhance existing audit_logs table cleanly & enforce strict append-only immutability
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS previous_values JSONB,
  ADD COLUMN IF NOT EXISTS new_values JSONB,
  ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'success',
  ADD COLUMN IF NOT EXISTS request_id VARCHAR(128);

CREATE INDEX IF NOT EXISTS idx_audit_logs_module ON public.audit_logs(module, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON public.audit_logs(action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON public.audit_logs(entity_type, entity_id);

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs table is strictly append-only and immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- 4. updated_at triggers for new tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['database_backups', 'tax_rule_versions']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();', t, t);
  END LOOP;
END $$;

-- 5. Row Level Security policies
ALTER TABLE public.database_backups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS admin_full_access_database_backups ON public.database_backups;
CREATE POLICY admin_full_access_database_backups ON public.database_backups
  FOR ALL TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());
DROP POLICY IF EXISTS deny_anon_database_backups ON public.database_backups;
CREATE POLICY deny_anon_database_backups ON public.database_backups
  FOR ALL TO anon USING (false) WITH CHECK (false);

ALTER TABLE public.tax_rule_versions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS admin_full_access_tax_rule_versions ON public.tax_rule_versions;
CREATE POLICY admin_full_access_tax_rule_versions ON public.tax_rule_versions
  FOR ALL TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());
DROP POLICY IF EXISTS deny_anon_tax_rule_versions ON public.tax_rule_versions;
CREATE POLICY deny_anon_tax_rule_versions ON public.tax_rule_versions
  FOR ALL TO anon USING (false) WITH CHECK (false);

-- Enforce SELECT + INSERT ONLY on audit_logs (no UPDATE/DELETE policies)
DROP POLICY IF EXISTS admin_full_access_audit_logs ON public.audit_logs;
DROP POLICY IF EXISTS admin_select_audit_logs ON public.audit_logs;
CREATE POLICY admin_select_audit_logs ON public.audit_logs
  FOR SELECT TO authenticated
  USING (public.is_active_admin());
DROP POLICY IF EXISTS admin_insert_audit_logs ON public.audit_logs;
CREATE POLICY admin_insert_audit_logs ON public.audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (public.is_active_admin());

-- 6. Private Supabase Storage bucket for database backups + RLS policies
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('database-backups', 'database-backups', FALSE, 52428800)
ON CONFLICT (id) DO UPDATE SET public = FALSE;

DROP POLICY IF EXISTS admin_storage_select ON storage.objects;
CREATE POLICY admin_storage_select
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id IN ('company-documents', 'generated-documents', 'authorized-stamps', 'database-backups')
  AND public.is_active_admin()
);

DROP POLICY IF EXISTS admin_storage_insert ON storage.objects;
CREATE POLICY admin_storage_insert
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id IN ('company-documents', 'generated-documents', 'authorized-stamps', 'database-backups')
  AND public.is_active_admin()
);

DROP POLICY IF EXISTS admin_storage_delete ON storage.objects;
CREATE POLICY admin_storage_delete
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id IN ('company-documents', 'generated-documents', 'authorized-stamps', 'database-backups')
  AND public.is_active_admin()
);

-- 7. Atomic Transactional Database Snapshot Restore RPC
-- Preserves existing audit_logs (append-only) and active admin session, rolls back cleanly on any failure.
CREATE OR REPLACE FUNCTION public.restore_database_snapshot(p_snapshot JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_delete_order TEXT[] := ARRAY[
    'notifications',
    'ai_actions',
    'ai_messages',
    'ai_conversations',
    'approvals',
    'deregistration_declarations',
    'deregistrations',
    'fta_reconsideration_letters',
    'compliance_tasks',
    'compliance_records',
    'corporate_tax_filing_reviews',
    'corporate_tax_registrations',
    'vat_filing_reviews',
    'vat_registrations',
    'vat_declarations',
    'invoice_items',
    'invoices',
    'reconciliation_matches',
    'reconciliations',
    'bank_transactions',
    'bank_statements',
    'suppliers',
    'customers',
    'financial_records',
    'generated_documents',
    'company_signatures',
    'company_stamps',
    'company_documents',
    'companies'
  ];
  v_insert_order TEXT[] := ARRAY[
    'companies',
    'company_documents',
    'company_stamps',
    'company_signatures',
    'generated_documents',
    'financial_records',
    'customers',
    'suppliers',
    'bank_statements',
    'bank_transactions',
    'reconciliations',
    'reconciliation_matches',
    'invoices',
    'invoice_items',
    'vat_declarations',
    'vat_registrations',
    'vat_filing_reviews',
    'corporate_tax_registrations',
    'corporate_tax_filing_reviews',
    'compliance_records',
    'compliance_tasks',
    'fta_reconsideration_letters',
    'deregistrations',
    'deregistration_declarations',
    'approvals',
    'ai_conversations',
    'ai_messages',
    'ai_actions',
    'notifications'
  ];
  v_tbl TEXT;
  v_row JSONB;
  v_restored_counts JSONB := '{}'::jsonb;
  v_count INTEGER;
BEGIN
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN
    RAISE EXCEPTION 'Invalid restore snapshot payload';
  END IF;

  -- Upsert missing admins without removing current active admin session
  IF jsonb_typeof(p_snapshot->'admins') = 'array' THEN
    FOR v_row IN SELECT * FROM jsonb_array_elements(p_snapshot->'admins')
    LOOP
      EXECUTE 'INSERT INTO public.admins SELECT * FROM jsonb_populate_record(NULL::public.admins, $1) ON CONFLICT (id) DO NOTHING'
      USING v_row;
    END LOOP;
  END IF;

  -- Clear operational tables in reverse FK dependency order inside single transaction
  FOREACH v_tbl IN ARRAY v_delete_order
  LOOP
    EXECUTE format('DELETE FROM public.%I', v_tbl);
  END LOOP;

  -- Restore operational tables in forward FK dependency order
  FOREACH v_tbl IN ARRAY v_insert_order
  LOOP
    v_count := 0;
    IF jsonb_typeof(p_snapshot->v_tbl) = 'array' THEN
      FOR v_row IN SELECT * FROM jsonb_array_elements(p_snapshot->v_tbl)
      LOOP
        EXECUTE format(
          'INSERT INTO public.%I SELECT * FROM jsonb_populate_record(NULL::public.%I, $1)',
          v_tbl, v_tbl
        )
        USING v_row;
        v_count := v_count + 1;
      END LOOP;
    END IF;
    v_restored_counts := v_restored_counts || jsonb_build_object(v_tbl, v_count);
  END LOOP;

  -- Preserve immutability of audit_logs: append only historical entries not already present
  IF jsonb_typeof(p_snapshot->'audit_logs') = 'array' THEN
    FOR v_row IN SELECT * FROM jsonb_array_elements(p_snapshot->'audit_logs')
    LOOP
      EXECUTE 'INSERT INTO public.audit_logs SELECT * FROM jsonb_populate_record(NULL::public.audit_logs, $1) ON CONFLICT (id) DO NOTHING'
      USING v_row;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('restoredCounts', v_restored_counts);
END;
$$;
