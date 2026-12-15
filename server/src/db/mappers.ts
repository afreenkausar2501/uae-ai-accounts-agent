import { AppError } from '../middleware/errorHandler';
import { isMissingTableError } from '../config/supabase';

export interface DbErrorLike {
  message: string;
  code?: string;
  details?: string | null;
}

export function assertNoDbError(error: DbErrorLike | null, context = 'Database operation'): void {
  if (!error) return;
  if (isMissingTableError(error)) {
    throw new AppError('Database tables do not exist yet. Run: npm run db:migrate', 503);
  }
  if (error.code === '23505') {
    throw new AppError(`${context}: Duplicate unique record (${error.details || error.message})`, 409);
  }
  if (error.code === '23503') {
    throw new AppError(`${context}: Referenced record does not exist (${error.details || error.message})`, 400);
  }
  if (error.code === '23514' || error.code === '22P02') {
    throw new AppError(`${context}: Invalid field value or constraint violation (${error.message})`, 400);
  }
  throw new AppError(`${context} failed: ${error.message}`, 500);
}

export function toCompanyRef(company: { id: string; name?: string; trn?: string | null; corporate_tax_trn?: string | null; trade_license_number?: string; emirate?: string } | null | undefined) {
  if (!company) return undefined;
  return {
    _id: company.id,
    id: company.id,
    name: company.name,
    trn: company.trn ?? undefined,
    corporateTaxTrn: company.corporate_tax_trn ?? undefined,
    tradeLicenseNumber: company.trade_license_number,
    emirate: company.emirate,
  };
}

export function mapAdmin(row: Record<string, any>) {
  return {
    _id: row.id as string,
    id: row.id as string,
    name: row.name as string,
    email: row.email as string,
    passwordHash: row.password_hash as string,
    role: row.role as 'admin',
    isActive: Boolean(row.is_active),
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at) : undefined,
    deletedAt: row.deleted_at ? new Date(row.deleted_at) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export function mapCompany(row: Record<string, any>) {
  return {
    _id: row.id as string,
    id: row.id as string,
    companyCode: row.company_code,
    name: row.name,
    legalName: row.legal_name ?? undefined,
    trn: row.trn ?? undefined,
    corporateTaxTrn: row.corporate_tax_trn ?? undefined,
    tradeLicenseNumber: row.trade_license_number,
    tradeLicenseAuthority: row.trade_license_authority ?? undefined,
    tradeLicenseExpiry: row.trade_license_expiry ?? undefined,
    emirate: row.emirate,
    address: row.address,
    poBox: row.po_box ?? undefined,
    email: row.email,
    phone: row.phone,
    website: row.website ?? undefined,
    businessActivity: row.business_activity ?? undefined,
    incorporationDate: row.incorporation_date ?? undefined,
    financialYearEndMonth: Number(row.financial_year_end_month ?? 12),
    vatRegistered: Boolean(row.vat_registered),
    ctRegistered: Boolean(row.ct_registered),
    verificationStatus: row.verification_status,
    verificationNotes: row.verification_notes ?? undefined,
    sourceDocumentIds: row.source_document_ids || [],
    entryHistory: row.entry_history || [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapFinancialRecord(row: Record<string, any>) {
  const company = row.companies ? toCompanyRef(row.companies) : row.company_id;
  return {
    _id: row.id as string,
    id: row.id as string,
    companyId: company,
    companyUuid: row.company_id as string,
    recordNumber: row.record_number,
    type: row.type,
    category: row.category,
    description: row.description,
    referenceNumber: row.reference_number ?? undefined,
    transactionDate: row.transaction_date,
    currency: row.currency || 'AED',
    amountAED: Number(row.amount_aed),
    vatRate: Number(row.vat_rate),
    vatAmountAED: Number(row.vat_amount_aed),
    totalAmountAED: Number(row.total_amount_aed),
    vatCategory: row.vat_category,
    deductibleForCT: Boolean(row.deductible_for_ct),
    counterpartyName: row.counterparty_name ?? undefined,
    counterpartyTrn: row.counterparty_trn ?? undefined,
    verificationStatus: row.verification_status,
    anomalyFlags: row.anomaly_flags || [],
    sourceFileName: row.source_file_name ?? undefined,
    sourceDocumentId: row.source_document_id ?? undefined,
    reconciled: Boolean(row.reconciled),
    entryHistory: row.entry_history || [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapCustomerOrSupplier(row: Record<string, any>) {
  const company = row.companies ? toCompanyRef(row.companies) : row.company_id;
  return {
    _id: row.id as string,
    id: row.id as string,
    companyId: company,
    name: row.name,
    trn: row.trn ?? undefined,
    email: row.email ?? undefined,
    phone: row.phone ?? undefined,
    address: row.address ?? undefined,
    emirate: row.emirate ?? undefined,
    paymentTermsDays: row.payment_terms_days !== undefined ? Number(row.payment_terms_days) : undefined,
    category: row.category ?? undefined,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapBankStatement(row: Record<string, any>) {
  const company = row.companies ? toCompanyRef(row.companies) : row.company_id;
  return {
    _id: row.id as string,
    id: row.id as string,
    companyId: company,
    companyUuid: row.company_id as string,
    bankName: row.bank_name,
    accountNumber: row.account_number,
    iban: row.iban ?? undefined,
    currency: row.currency || 'AED',
    periodStart: row.period_start,
    periodEnd: row.period_end,
    openingBalanceAED: Number(row.opening_balance_aed),
    closingBalanceAED: Number(row.closing_balance_aed),
    fileName: row.file_name,
    filePath: row.file_path,
    storageBucket: row.storage_bucket ?? undefined,
    fileType: row.file_type,
    extractionMethod: row.extraction_method,
    transactionCount: Number(row.transaction_count),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapBankTransaction(row: Record<string, any>) {
  return {
    _id: row.id as string,
    id: row.id as string,
    companyId: row.company_id,
    statementId: row.statement_id,
    transactionDate: row.transaction_date,
    description: row.description,
    reference: row.reference ?? undefined,
    direction: row.direction,
    amountAED: Number(row.amount_aed),
    balanceAED: row.balance_aed !== null && row.balance_aed !== undefined ? Number(row.balance_aed) : undefined,
    matchStatus: row.match_status,
    matchedFinancialRecordId: row.financial_records
      ? {
          _id: row.financial_records.id,
          recordNumber: row.financial_records.record_number,
          description: row.financial_records.description,
          amountAED: Number(row.financial_records.amount_aed),
          totalAmountAED: Number(row.financial_records.total_amount_aed),
          transactionDate: row.financial_records.transaction_date,
          type: row.financial_records.type,
        }
      : row.matched_financial_record_id ?? undefined,
    mismatchReason: row.mismatch_reason ?? undefined,
    isDuplicate: Boolean(row.is_duplicate),
    createdAt: row.created_at,
  };
}

export function mapReconciliation(row: Record<string, any>) {
  return {
    _id: row.id as string,
    id: row.id as string,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    statementId: row.bank_statements
      ? {
          _id: row.bank_statements.id,
          bankName: row.bank_statements.bank_name,
          accountNumber: row.bank_statements.account_number,
          periodStart: row.bank_statements.period_start,
          periodEnd: row.bank_statements.period_end,
        }
      : row.statement_id,
    reconciliationNumber: row.reconciliation_number,
    totalBankTransactions: Number(row.total_bank_transactions),
    matchedCount: Number(row.matched_count),
    unmatchedCount: Number(row.unmatched_count),
    duplicateCount: Number(row.duplicate_count),
    mismatchCount: Number(row.mismatch_count),
    bankClosingBalanceAED: Number(row.bank_closing_balance_aed),
    bookClosingBalanceAED: Number(row.book_closing_balance_aed),
    varianceAED: Number(row.variance_aed),
    status: row.status,
    approvedBy: row.approved_by ?? undefined,
    approvedAt: row.approved_at ?? undefined,
    reportDocumentId: row.report_document_id ?? undefined,
    notes: row.notes ?? undefined,
    createdAt: row.created_at,
  };
}

export function mapInvoice(row: Record<string, any>, items: Record<string, any>[] = []) {
  return {
    _id: row.id as string,
    id: row.id as string,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    companyUuid: row.company_id as string,
    customerId: row.customer_id ?? undefined,
    invoiceNumber: row.invoice_number,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    supplierName: row.supplier_name,
    supplierTrn: row.supplier_trn ?? undefined,
    supplierAddress: row.supplier_address,
    customerName: row.customer_name,
    customerTrn: row.customer_trn ?? undefined,
    customerAddress: row.customer_address,
    items: items.map((i) => ({
      id: i.id,
      description: i.description,
      quantity: Number(i.quantity),
      unitPriceAED: Number(i.unit_price_aed),
      discountAED: Number(i.discount_aed),
      vatRate: Number(i.vat_rate),
      taxableAmountAED: Number(i.taxable_amount_aed),
      vatAmountAED: Number(i.vat_amount_aed),
      lineTotalAED: Number(i.line_total_aed),
    })),
    subtotalAED: Number(row.subtotal_aed),
    discountTotalAED: Number(row.discount_total_aed),
    taxableAmountAED: Number(row.taxable_amount_aed),
    vatTotalAED: Number(row.vat_total_aed),
    grandTotalAED: Number(row.grand_total_aed),
    currency: row.currency || 'AED',
    ruleVersion: row.rule_version,
    status: row.status,
    notes: row.notes ?? undefined,
    approvedBy: row.approved_by ?? undefined,
    approvedAt: row.approved_at ?? undefined,
    issuedAt: row.issued_at ?? undefined,
    pdfDocumentId: row.pdf_document_id ?? undefined,
    history: row.history || [],
    createdAt: row.created_at,
  };
}

export function mapGeneratedDocument(row: Record<string, any>) {
  return {
    _id: row.id as string,
    id: row.id as string,
    companyId: row.companies ? toCompanyRef(row.companies) : row.company_id,
    companyUuid: row.company_id as string,
    module: row.module,
    sourceEntityType: row.source_entity_type,
    sourceEntityId: row.source_entity_id,
    documentCategory: row.document_category,
    title: row.title,
    fileName: row.file_name,
    filePath: row.file_path,
    storageBucket: row.storage_bucket ?? undefined,
    version: Number(row.version),
    isStamped: Boolean(row.is_stamped),
    isSigned: Boolean(row.is_signed),
    stampId: row.stamp_id ?? undefined,
    signatureId: row.signature_id ?? undefined,
    approvedBy: row.approved_by ?? undefined,
    approvedAt: row.approved_at ?? undefined,
    templateName: row.template_name ?? undefined,
    createdAt: row.created_at,
  };
}
