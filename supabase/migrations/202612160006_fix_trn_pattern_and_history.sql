-- Migration 0006: Fix double-escaped trnPattern in seeded tax_rule_versions & add parent lineage columns

ALTER TABLE public.tax_rule_versions
  ADD COLUMN IF NOT EXISTS parent_version VARCHAR(64),
  ADD COLUMN IF NOT EXISTS restored_from_id UUID REFERENCES public.tax_rule_versions(id) ON DELETE SET NULL;

-- Fix literal double-escaped regex ("^100\\\\d{12}$") in seeded JSONB rows back to "^100\\d{12}$" (single regex backslash \d)
UPDATE public.tax_rule_versions
SET rules_payload = jsonb_set(
  rules_payload,
  '{vat,trnPattern}',
  to_jsonb('^100\d{12}$'::text),
  true
)
WHERE version IN ('UAE-TAX-2025.1', 'UAE-TAX-2024.1')
  AND (rules_payload->'vat'->>'trnPattern') = '^100\\d{12}$';

-- Set lineage on UAE-TAX-2025.1 cleanly
UPDATE public.tax_rule_versions
SET parent_version = 'UAE-TAX-2024.1'
WHERE version = 'UAE-TAX-2025.1'
  AND parent_version IS NULL;
