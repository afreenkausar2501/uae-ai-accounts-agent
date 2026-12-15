-- UAE AI Accounts Department Agent — Supabase PostgreSQL Initial Schema
-- Normalized 31-table relational schema migrating all 27 MongoDB collections

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Trigger function for automatic updated_at maintenance
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. admins
CREATE TABLE IF NOT EXISTS public.admins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(200) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'admin' CHECK (role IN ('admin')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. companies
CREATE TABLE IF NOT EXISTS public.companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_code VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(255) NOT NULL,
  legal_name VARCHAR(255),
  trn VARCHAR(32),
  corporate_tax_trn VARCHAR(32),
  trade_license_number VARCHAR(128) NOT NULL,
  trade_license_authority VARCHAR(255),
  trade_license_expiry DATE,
  emirate VARCHAR(64) NOT NULL DEFAULT 'Dubai' CHECK (
    emirate IN ('Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah')
  ),
  address TEXT NOT NULL,
  po_box VARCHAR(64),
  email VARCHAR(255) NOT NULL,
  phone VARCHAR(64) NOT NULL,
  website VARCHAR(255),
  business_activity TEXT,
  incorporation_date DATE,
  financial_year_end_month SMALLINT NOT NULL DEFAULT 12 CHECK (financial_year_end_month BETWEEN 1 AND 12),
  vat_registered BOOLEAN NOT NULL DEFAULT FALSE,
  ct_registered BOOLEAN NOT NULL DEFAULT FALSE,
  verification_status VARCHAR(32) NOT NULL DEFAULT 'pending_review' CHECK (
    verification_status IN ('pending_review', 'verified', 'rejected')
  ),
  verification_notes TEXT,
  source_document_ids UUID[] NOT NULL DEFAULT '{}',
  entry_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_companies_trn ON public.companies(trn) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_companies_trade_license ON public.companies(trade_license_number) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_companies_verification_status ON public.companies(verification_status) WHERE deleted_at IS NULL;

-- 17. company_documents (created before tables referencing documents)
CREATE TABLE IF NOT EXISTS public.company_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  document_type VARCHAR(64) NOT NULL CHECK (
    document_type IN (
      'trade_license', 'vat_certificate', 'ct_certificate', 'emirates_id',
      'passport', 'moa', 'bank_statement', 'financial_statement', 'invoice', 'fta_notice', 'other'
    )
  ),
  title VARCHAR(255) NOT NULL,
  document_number VARCHAR(128),
  issue_date DATE,
  expiry_date DATE,
  expiry_status VARCHAR(32) NOT NULL DEFAULT 'no_expiry' CHECK (
    expiry_status IN ('valid', 'expiring_30', 'expiring_60', 'expiring_90', 'expired', 'no_expiry', 'renewed')
  ),
  file_name VARCHAR(255) NOT NULL,
  file_path TEXT NOT NULL,
  storage_bucket VARCHAR(128),
  mime_type VARCHAR(128) NOT NULL,
  file_size BIGINT NOT NULL CHECK (file_size >= 0),
  extracted_text TEXT,
  extracted_fields JSONB,
  ocr_confidence NUMERIC(5,2),
  status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'renewed')),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_company_documents_company ON public.company_documents(company_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_company_documents_expiry ON public.company_documents(expiry_date, expiry_status) WHERE deleted_at IS NULL;

-- 23. company_stamps
CREATE TABLE IF NOT EXISTS public.company_stamps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  label VARCHAR(255) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  file_path TEXT NOT NULL,
  storage_bucket VARCHAR(128),
  mime_type VARCHAR(128) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  uploaded_by UUID NOT NULL REFERENCES public.admins(id),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_company_stamps_company ON public.company_stamps(company_id) WHERE deleted_at IS NULL;

-- 24. company_signatures
CREATE TABLE IF NOT EXISTS public.company_signatures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  label VARCHAR(255) NOT NULL,
  authorized_person_name VARCHAR(255),
  authorized_role VARCHAR(255),
  file_name VARCHAR(255) NOT NULL,
  file_path TEXT NOT NULL,
  storage_bucket VARCHAR(128),
  mime_type VARCHAR(128) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  uploaded_by UUID NOT NULL REFERENCES public.admins(id),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_company_signatures_company ON public.company_signatures(company_id) WHERE deleted_at IS NULL;

-- 25. generated_documents
CREATE TABLE IF NOT EXISTS public.generated_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  module VARCHAR(64) NOT NULL,
  source_entity_type VARCHAR(64) NOT NULL,
  source_entity_id UUID NOT NULL,
  document_category VARCHAR(64) NOT NULL CHECK (
    document_category IN (
      'invoice_pdf', 'vat_declaration_pdf', 'vat_registration_report', 'vat_filing_report',
      'ct_registration_report', 'ct_filing_report', 'reconciliation_report', 'verification_report',
      'expiry_report', 'compliance_report', 'fta_reconsideration_pdf', 'deregistration_declaration_pdf',
      'stamped_signed_pdf'
    )
  ),
  title VARCHAR(255) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  file_path TEXT NOT NULL,
  storage_bucket VARCHAR(128),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  is_stamped BOOLEAN NOT NULL DEFAULT FALSE,
  is_signed BOOLEAN NOT NULL DEFAULT FALSE,
  stamp_id UUID REFERENCES public.company_stamps(id) ON DELETE SET NULL,
  signature_id UUID REFERENCES public.company_signatures(id) ON DELETE SET NULL,
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  template_name VARCHAR(128),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_generated_docs_source ON public.generated_documents(source_entity_type, source_entity_id) WHERE deleted_at IS NULL;

-- 3. financial_records
CREATE TABLE IF NOT EXISTS public.financial_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  record_number VARCHAR(64) NOT NULL UNIQUE,
  type VARCHAR(32) NOT NULL CHECK (type IN ('income', 'expense', 'asset', 'liability', 'equity')),
  category VARCHAR(128) NOT NULL,
  description TEXT NOT NULL,
  reference_number VARCHAR(128),
  transaction_date DATE NOT NULL,
  currency VARCHAR(12) NOT NULL DEFAULT 'AED',
  amount_aed NUMERIC(14,2) NOT NULL CHECK (amount_aed >= 0),
  vat_rate NUMERIC(5,2) NOT NULL DEFAULT 5.00 CHECK (vat_rate >= 0 AND vat_rate <= 100),
  vat_amount_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (vat_amount_aed >= 0),
  total_amount_aed NUMERIC(14,2) NOT NULL CHECK (total_amount_aed >= 0),
  vat_category VARCHAR(32) NOT NULL DEFAULT 'standard_5' CHECK (
    vat_category IN ('standard_5', 'zero_rated', 'exempt', 'out_of_scope')
  ),
  deductible_for_ct BOOLEAN NOT NULL DEFAULT TRUE,
  counterparty_name VARCHAR(255),
  counterparty_trn VARCHAR(32),
  verification_status VARCHAR(32) NOT NULL DEFAULT 'pending_review' CHECK (
    verification_status IN ('pending_review', 'verified', 'rejected')
  ),
  anomaly_flags TEXT[] NOT NULL DEFAULT '{}',
  source_file_name VARCHAR(255),
  source_document_id UUID REFERENCES public.company_documents(id) ON DELETE SET NULL,
  reconciled BOOLEAN NOT NULL DEFAULT FALSE,
  entry_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_financial_records_company_date ON public.financial_records(company_id, transaction_date DESC) WHERE deleted_at IS NULL;

-- 4. customers
CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  trn VARCHAR(32),
  email VARCHAR(255),
  phone VARCHAR(64),
  address TEXT,
  emirate VARCHAR(64),
  payment_terms_days INTEGER NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
  status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. suppliers
CREATE TABLE IF NOT EXISTS public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  trn VARCHAR(32),
  email VARCHAR(255),
  phone VARCHAR(64),
  address TEXT,
  emirate VARCHAR(64),
  category VARCHAR(128),
  status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. bank_statements
CREATE TABLE IF NOT EXISTS public.bank_statements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  bank_name VARCHAR(255) NOT NULL,
  account_number VARCHAR(128) NOT NULL,
  iban VARCHAR(64),
  currency VARCHAR(12) NOT NULL DEFAULT 'AED',
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  opening_balance_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  closing_balance_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  file_name VARCHAR(255) NOT NULL,
  file_path TEXT NOT NULL,
  storage_bucket VARCHAR(128),
  file_type VARCHAR(32) NOT NULL,
  extraction_method VARCHAR(32) NOT NULL DEFAULT 'csv' CHECK (
    extraction_method IN ('csv', 'xlsx', 'pdf_text', 'ocr', 'ai')
  ),
  transaction_count INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL DEFAULT 'uploaded' CHECK (
    status IN ('uploaded', 'parsed', 'reconciling', 'reconciled')
  ),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. bank_transactions
CREATE TABLE IF NOT EXISTS public.bank_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  statement_id UUID NOT NULL REFERENCES public.bank_statements(id) ON DELETE CASCADE,
  transaction_date DATE NOT NULL,
  description TEXT NOT NULL,
  reference VARCHAR(128),
  direction VARCHAR(16) NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount_aed NUMERIC(14,2) NOT NULL CHECK (amount_aed >= 0),
  balance_aed NUMERIC(14,2),
  match_status VARCHAR(32) NOT NULL DEFAULT 'unmatched' CHECK (
    match_status IN ('unmatched', 'matched', 'manual_matched', 'mismatch', 'duplicate')
  ),
  matched_financial_record_id UUID REFERENCES public.financial_records(id) ON DELETE SET NULL,
  mismatch_reason TEXT,
  is_duplicate BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bank_transactions_stmt ON public.bank_transactions(statement_id, transaction_date) WHERE deleted_at IS NULL;

-- 8. reconciliations
CREATE TABLE IF NOT EXISTS public.reconciliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  statement_id UUID NOT NULL REFERENCES public.bank_statements(id) ON DELETE CASCADE,
  reconciliation_number VARCHAR(64) NOT NULL UNIQUE,
  total_bank_transactions INTEGER NOT NULL DEFAULT 0,
  matched_count INTEGER NOT NULL DEFAULT 0,
  unmatched_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  mismatch_count INTEGER NOT NULL DEFAULT 0,
  bank_closing_balance_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  book_closing_balance_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  variance_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved')),
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  report_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  notes TEXT,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. reconciliation_matches
CREATE TABLE IF NOT EXISTS public.reconciliation_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reconciliation_id UUID NOT NULL REFERENCES public.reconciliations(id) ON DELETE CASCADE,
  bank_transaction_id UUID NOT NULL REFERENCES public.bank_transactions(id) ON DELETE CASCADE,
  financial_record_id UUID REFERENCES public.financial_records(id) ON DELETE SET NULL,
  match_type VARCHAR(32) NOT NULL CHECK (match_type IN ('auto', 'manual', 'mismatch', 'duplicate', 'unmatched')),
  matched_amount_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (reconciliation_id, bank_transaction_id)
);

-- 10. invoices
CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  invoice_number VARCHAR(64) NOT NULL UNIQUE,
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  supplier_name VARCHAR(255) NOT NULL,
  supplier_trn VARCHAR(32),
  supplier_address TEXT NOT NULL,
  customer_name VARCHAR(255) NOT NULL,
  customer_trn VARCHAR(32),
  customer_address TEXT NOT NULL,
  subtotal_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  discount_total_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  taxable_amount_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  vat_total_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  grand_total_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  currency VARCHAR(12) NOT NULL DEFAULT 'AED',
  rule_version VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'issued')),
  notes TEXT,
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  issued_at TIMESTAMPTZ,
  pdf_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. invoice_items
CREATE TABLE IF NOT EXISTS public.invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  line_order INTEGER NOT NULL DEFAULT 1,
  description TEXT NOT NULL,
  quantity NUMERIC(14,4) NOT NULL CHECK (quantity > 0),
  unit_price_aed NUMERIC(14,2) NOT NULL CHECK (unit_price_aed >= 0),
  discount_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (discount_aed >= 0),
  vat_rate NUMERIC(5,2) NOT NULL DEFAULT 5.00 CHECK (vat_rate >= 0 AND vat_rate <= 100),
  taxable_amount_aed NUMERIC(14,2) NOT NULL,
  vat_amount_aed NUMERIC(14,2) NOT NULL,
  line_total_aed NUMERIC(14,2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON public.invoice_items(invoice_id);

-- 13. vat_declarations
CREATE TABLE IF NOT EXISTS public.vat_declarations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  declaration_number VARCHAR(64) NOT NULL UNIQUE,
  tax_period VARCHAR(64) NOT NULL,
  trailing_12m_taxable_turnover_aed NUMERIC(14,2) NOT NULL CHECK (trailing_12m_taxable_turnover_aed >= 0),
  expected_next_30d_taxable_turnover_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (expected_next_30d_taxable_turnover_aed >= 0),
  exempt_supplies_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (exempt_supplies_aed >= 0),
  imports_reverse_charge_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (imports_reverse_charge_aed >= 0),
  eligibility_result VARCHAR(32) NOT NULL CHECK (eligibility_result IN ('MANDATORY', 'VOLUNTARY', 'NOT_ELIGIBLE')),
  eligibility_rationale TEXT NOT NULL,
  rule_version VARCHAR(64) NOT NULL,
  document_checklist JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_review_summary TEXT,
  declaration_content TEXT NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'finalized')),
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  pdf_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. vat_registrations
CREATE TABLE IF NOT EXISTS public.vat_registrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  case_number VARCHAR(64) NOT NULL UNIQUE,
  declaration_id UUID REFERENCES public.vat_declarations(id) ON DELETE SET NULL,
  business_details JSONB NOT NULL,
  supporting_document_ids UUID[] NOT NULL DEFAULT '{}',
  fta_reference_number VARCHAR(128),
  trn_issued VARCHAR(32),
  certificate_document_id UUID REFERENCES public.company_documents(id) ON DELETE SET NULL,
  submission_date DATE,
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'pending_approval', 'approved_for_submission', 'submitted', 'registered', 'rejected')
  ),
  rule_version VARCHAR(64) NOT NULL,
  verification_issues TEXT[] NOT NULL DEFAULT '{}',
  admin_approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  admin_approved_at TIMESTAMPTZ,
  report_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  notes TEXT,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 14. vat_filing_reviews
CREATE TABLE IF NOT EXISTS public.vat_filing_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  review_number VARCHAR(64) NOT NULL UNIQUE,
  tax_period VARCHAR(64) NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  due_date DATE NOT NULL,
  rule_version VARCHAR(64) NOT NULL,
  return_data JSONB NOT NULL,
  accounting_computed JSONB NOT NULL,
  discrepancies JSONB NOT NULL DEFAULT '[]'::jsonb,
  missing_invoice_references TEXT[] NOT NULL DEFAULT '{}',
  potential_errors TEXT[] NOT NULL DEFAULT '{}',
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'ready_to_file', 'filed')),
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  report_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  source_file_name VARCHAR(255),
  notes TEXT,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15. corporate_tax_registrations
CREATE TABLE IF NOT EXISTS public.corporate_tax_registrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  case_number VARCHAR(64) NOT NULL UNIQUE,
  legal_entity_type VARCHAR(32) NOT NULL DEFAULT 'LLC' CHECK (
    legal_entity_type IN ('LLC', 'FreeZone', 'SoleEstablishment', 'Branch', 'PJSC', 'Other')
  ),
  trade_license_number VARCHAR(128) NOT NULL,
  financial_year_start_month SMALLINT NOT NULL DEFAULT 1 CHECK (financial_year_start_month BETWEEN 1 AND 12),
  financial_year_end_month SMALLINT NOT NULL DEFAULT 12 CHECK (financial_year_end_month BETWEEN 1 AND 12),
  annual_revenue_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (annual_revenue_aed >= 0),
  business_activity TEXT NOT NULL,
  authorized_signatory VARCHAR(255) NOT NULL,
  supporting_document_ids UUID[] NOT NULL DEFAULT '{}',
  mandatory_validation_errors TEXT[] NOT NULL DEFAULT '{}',
  declaration_content TEXT,
  fta_reference_number VARCHAR(128),
  ct_trn_issued VARCHAR(32),
  certificate_document_id UUID REFERENCES public.company_documents(id) ON DELETE SET NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'pending_approval', 'approved_for_submission', 'submitted', 'registered', 'rejected')
  ),
  rule_version VARCHAR(64) NOT NULL,
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  report_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. corporate_tax_filing_reviews
CREATE TABLE IF NOT EXISTS public.corporate_tax_filing_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  review_number VARCHAR(64) NOT NULL UNIQUE,
  tax_period VARCHAR(64) NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  filing_deadline DATE NOT NULL,
  rule_version VARCHAR(64) NOT NULL,
  total_income_aed NUMERIC(14,2) NOT NULL,
  total_expenses_aed NUMERIC(14,2) NOT NULL,
  accounting_profit_aed NUMERIC(14,2) NOT NULL,
  deductible_expenses_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  non_deductible_expenses_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  entertainment_expenses_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  entertainment_disallowed_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  exempt_income_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  adjusted_taxable_income_aed NUMERIC(14,2) NOT NULL,
  zero_bracket_taxable_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  standard_bracket_taxable_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
  corporate_tax_payable_aed NUMERIC(14,2) NOT NULL,
  elect_small_business_relief BOOLEAN NOT NULL DEFAULT FALSE,
  small_business_relief_applied BOOLEAN NOT NULL DEFAULT FALSE,
  tax_adjustments JSONB NOT NULL DEFAULT '[]'::jsonb,
  missing_documents TEXT[] NOT NULL DEFAULT '{}',
  ai_review_notes TEXT,
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'finalized')),
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  report_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 18. compliance_records
CREATE TABLE IF NOT EXISTS public.compliance_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  compliance_code VARCHAR(64) NOT NULL UNIQUE,
  vat_compliance_status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (
    vat_compliance_status IN ('compliant', 'pending', 'overdue', 'not_applicable')
  ),
  ct_compliance_status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (
    ct_compliance_status IN ('compliant', 'pending', 'overdue', 'not_applicable')
  ),
  trade_license_status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (
    trade_license_status IN ('compliant', 'pending', 'overdue')
  ),
  next_vat_filing_date DATE,
  next_ct_filing_date DATE,
  trade_license_renewal_date DATE,
  overall_score_percent INTEGER NOT NULL DEFAULT 0 CHECK (overall_score_percent BETWEEN 0 AND 100),
  checklist JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_reviewed_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 19. compliance_tasks
CREATE TABLE IF NOT EXISTS public.compliance_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  compliance_id UUID REFERENCES public.compliance_records(id) ON DELETE SET NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT,
  category VARCHAR(32) NOT NULL CHECK (category IN ('VAT', 'CorporateTax', 'TradeLicense', 'Audit', 'Other')),
  due_date DATE NOT NULL,
  priority VARCHAR(16) NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'critical')),
  status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'overdue')),
  completed_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 20. fta_reconsideration_letters
CREATE TABLE IF NOT EXISTS public.fta_reconsideration_letters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  letter_number VARCHAR(64) NOT NULL UNIQUE,
  tax_type VARCHAR(32) NOT NULL DEFAULT 'VAT' CHECK (tax_type IN ('VAT', 'CorporateTax', 'Excise')),
  fta_decision_reference VARCHAR(128) NOT NULL,
  fta_decision_date DATE NOT NULL,
  assessment_number VARCHAR(128),
  penalty_amount_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (penalty_amount_aed >= 0),
  reason_for_reconsideration TEXT NOT NULL,
  legal_grounds_summary TEXT,
  supporting_document_ids UUID[] NOT NULL DEFAULT '{}',
  draft_content TEXT NOT NULL,
  generated_by_ai BOOLEAN NOT NULL DEFAULT FALSE,
  ai_provider_used VARCHAR(128),
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'submitted')),
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  pdf_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 21. deregistrations
CREATE TABLE IF NOT EXISTS public.deregistrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  case_number VARCHAR(64) NOT NULL UNIQUE,
  tax_type VARCHAR(32) NOT NULL CHECK (tax_type IN ('VAT', 'CorporateTax')),
  reason TEXT NOT NULL,
  cessation_or_threshold_date DATE NOT NULL,
  trailing_12m_turnover_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (trailing_12m_turnover_aed >= 0),
  outstanding_tax_liability_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (outstanding_tax_liability_aed >= 0),
  outstanding_returns_count INTEGER NOT NULL DEFAULT 0 CHECK (outstanding_returns_count >= 0),
  eligible_for_deregistration BOOLEAN NOT NULL DEFAULT FALSE,
  eligibility_notes TEXT NOT NULL,
  rule_version VARCHAR(64) NOT NULL,
  missing_documents TEXT[] NOT NULL DEFAULT '{}',
  supporting_document_ids UUID[] NOT NULL DEFAULT '{}',
  certificate_document_id UUID REFERENCES public.company_documents(id) ON DELETE SET NULL,
  fta_reference_number VARCHAR(128),
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'pending_approval', 'approved_for_submission', 'submitted', 'deregistered', 'rejected')
  ),
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 22. deregistration_declarations
CREATE TABLE IF NOT EXISTS public.deregistration_declarations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  deregistration_id UUID REFERENCES public.deregistrations(id) ON DELETE SET NULL,
  declaration_number VARCHAR(64) NOT NULL UNIQUE,
  tax_type VARCHAR(32) NOT NULL CHECK (tax_type IN ('VAT', 'CorporateTax')),
  reason TEXT NOT NULL,
  effective_date DATE NOT NULL,
  final_taxable_turnover_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (final_taxable_turnover_aed >= 0),
  final_assets_value_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (final_assets_value_aed >= 0),
  final_liabilities_aed NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (final_liabilities_aed >= 0),
  supporting_documents_verified BOOLEAN NOT NULL DEFAULT FALSE,
  declaration_content TEXT NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'finalized')),
  approved_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  pdf_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 29. approvals
CREATE TABLE IF NOT EXISTS public.approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
  module VARCHAR(64) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id UUID NOT NULL,
  action_type VARCHAR(128) NOT NULL,
  title VARCHAR(255) NOT NULL,
  summary TEXT NOT NULL,
  payload_snapshot JSONB,
  requested_by VARCHAR(255) NOT NULL DEFAULT 'AI Agent / System',
  status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'edited_and_approved')),
  reviewed_by UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  reviewer_notes TEXT,
  generated_document_id UUID REFERENCES public.generated_documents(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_approvals_status ON public.approvals(status, created_at DESC) WHERE deleted_at IS NULL;

-- 26. ai_conversations
CREATE TABLE IF NOT EXISTS public.ai_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES public.admins(id) ON DELETE CASCADE,
  company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
  title VARCHAR(255) NOT NULL DEFAULT 'AI Accounts Session',
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 28. ai_actions
CREATE TABLE IF NOT EXISTS public.ai_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID REFERENCES public.ai_conversations(id) ON DELETE SET NULL,
  admin_id UUID NOT NULL REFERENCES public.admins(id) ON DELETE CASCADE,
  company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
  module VARCHAR(64) NOT NULL,
  instruction TEXT NOT NULL,
  provider_used VARCHAR(128) NOT NULL,
  execution_mode VARCHAR(32) NOT NULL CHECK (execution_mode IN ('llm', 'deterministic_fallback', 'unconfigured')),
  extracted_data JSONB,
  suggested_fields JSONB,
  missing_fields TEXT[] NOT NULL DEFAULT '{}',
  inconsistencies TEXT[] NOT NULL DEFAULT '{}',
  recommended_next_step TEXT NOT NULL DEFAULT '',
  requires_approval BOOLEAN NOT NULL DEFAULT TRUE,
  approval_id UUID REFERENCES public.approvals(id) ON DELETE SET NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending_review' CHECK (
    status IN ('completed', 'pending_review', 'approved', 'rejected', 'error')
  ),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 27. ai_messages
CREATE TABLE IF NOT EXISTS public.ai_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.ai_conversations(id) ON DELETE CASCADE,
  role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  detected_module VARCHAR(64),
  ai_action_id UUID REFERENCES public.ai_actions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 30. notifications
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
  module VARCHAR(64) NOT NULL,
  severity VARCHAR(16) NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  title VARCHAR(255) NOT NULL,
  message TEXT NOT NULL,
  link_path VARCHAR(255),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 31. audit_logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  actor_email VARCHAR(255) NOT NULL,
  company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
  module VARCHAR(64) NOT NULL,
  action VARCHAR(128) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id TEXT,
  details JSONB,
  ip_address VARCHAR(64),
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs(created_at DESC);

-- Attach updated_at triggers to tables containing updated_at
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'admins', 'companies', 'company_documents', 'company_stamps', 'company_signatures',
    'generated_documents', 'financial_records', 'customers', 'suppliers', 'bank_statements',
    'bank_transactions', 'reconciliations', 'invoices', 'vat_declarations', 'vat_registrations',
    'vat_filing_reviews', 'corporate_tax_registrations', 'corporate_tax_filing_reviews',
    'compliance_records', 'compliance_tasks', 'fta_reconsideration_letters', 'deregistrations',
    'deregistration_declarations', 'approvals', 'ai_conversations', 'ai_actions', 'notifications'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();', t, t);
  END LOOP;
END $$;
