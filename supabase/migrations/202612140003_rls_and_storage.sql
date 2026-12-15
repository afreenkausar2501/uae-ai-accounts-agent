-- Row Level Security (RLS) & Private Storage Bucket Policies
-- Restricts all sensitive financial, tax, document, and audit records to authorized administrators.

CREATE OR REPLACE FUNCTION public.is_active_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.admins a
    WHERE a.deleted_at IS NULL
      AND a.is_active = TRUE
      AND a.role = 'admin'
      AND (
        LOWER(a.email) = LOWER(COALESCE(auth.jwt() ->> 'email', ''))
        OR a.id::TEXT = COALESCE(auth.uid()::TEXT, '')
      )
  );
$$;

-- Enable RLS and enforce admin-only access on all 31 tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'admins', 'companies', 'financial_records', 'customers', 'suppliers',
    'bank_statements', 'bank_transactions', 'reconciliations', 'reconciliation_matches',
    'invoices', 'invoice_items', 'vat_registrations', 'vat_declarations', 'vat_filing_reviews',
    'corporate_tax_registrations', 'corporate_tax_filing_reviews', 'company_documents',
    'compliance_records', 'compliance_tasks', 'fta_reconsideration_letters', 'deregistrations',
    'deregistration_declarations', 'company_stamps', 'company_signatures', 'generated_documents',
    'ai_conversations', 'ai_messages', 'ai_actions', 'approvals', 'notifications', 'audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS admin_full_access_%I ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY admin_full_access_%I ON public.%I FOR ALL TO authenticated USING (public.is_active_admin()) WITH CHECK (public.is_active_admin());',
      tbl, tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS deny_anon_%I ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY deny_anon_%I ON public.%I FOR ALL TO anon USING (false) WITH CHECK (false);',
      tbl, tbl
    );
  END LOOP;
END $$;

-- Private Supabase Storage buckets for sensitive accounting & compliance files
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES
  ('company-documents', 'company-documents', FALSE, 15728640),
  ('generated-documents', 'generated-documents', FALSE, 15728640),
  ('authorized-stamps', 'authorized-stamps', FALSE, 5242880)
ON CONFLICT (id) DO UPDATE SET public = FALSE;

DROP POLICY IF EXISTS admin_storage_select ON storage.objects;
CREATE POLICY admin_storage_select
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id IN ('company-documents', 'generated-documents', 'authorized-stamps')
  AND public.is_active_admin()
);

DROP POLICY IF EXISTS admin_storage_insert ON storage.objects;
CREATE POLICY admin_storage_insert
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id IN ('company-documents', 'generated-documents', 'authorized-stamps')
  AND public.is_active_admin()
);

DROP POLICY IF EXISTS admin_storage_delete ON storage.objects;
CREATE POLICY admin_storage_delete
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id IN ('company-documents', 'generated-documents', 'authorized-stamps')
  AND public.is_active_admin()
);
