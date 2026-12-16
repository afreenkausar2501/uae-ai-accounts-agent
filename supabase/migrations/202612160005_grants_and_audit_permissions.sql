-- Migration 0005: Explicit role grants for new tables & strict append-only permissions on audit_logs

REVOKE ALL ON public.database_backups FROM anon;
REVOKE ALL ON public.tax_rule_versions FROM anon;
REVOKE ALL ON public.audit_logs FROM anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.database_backups TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tax_rule_versions TO authenticated, service_role;

-- Enforce append-only database privileges on audit_logs
GRANT SELECT, INSERT ON public.audit_logs TO authenticated, service_role;
REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM PUBLIC, anon, authenticated, service_role;

-- Lock down snapshot restore RPC to service_role only (server backend)
REVOKE ALL ON FUNCTION public.restore_database_snapshot(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_database_snapshot(JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';
