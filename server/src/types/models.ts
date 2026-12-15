export interface IAdmin {
  _id: string;
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: 'admin';
  isActive: boolean;
  lastLoginAt?: Date;
  deletedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IInvoiceItem {
  id?: string;
  description: string;
  quantity: number;
  unitPriceAED: number;
  discountAED: number;
  vatRate: number;
  taxableAmountAED: number;
  vatAmountAED: number;
  lineTotalAED: number;
}

export interface IInvoice {
  _id: string;
  id: string;
  companyId: string;
  customerId?: string;
  invoiceNumber: string;
  issueDate: Date | string;
  dueDate: Date | string;
  supplierName: string;
  supplierTrn?: string;
  supplierAddress: string;
  customerName: string;
  customerTrn?: string;
  customerAddress: string;
  items: IInvoiceItem[];
  subtotalAED: number;
  discountTotalAED: number;
  taxableAmountAED: number;
  vatTotalAED: number;
  grandTotalAED: number;
  currency: string;
  ruleVersion: string;
  status: 'draft' | 'pending_approval' | 'approved' | 'issued';
  notes?: string;
  approvedBy?: string;
  approvedAt?: Date | string;
  issuedAt?: Date | string;
  pdfDocumentId?: string;
}

export type GeneratedDocumentCategory =
  | 'invoice_pdf'
  | 'vat_declaration_pdf'
  | 'vat_registration_report'
  | 'vat_filing_report'
  | 'ct_registration_report'
  | 'ct_filing_report'
  | 'reconciliation_report'
  | 'verification_report'
  | 'expiry_report'
  | 'compliance_report'
  | 'fta_reconsideration_pdf'
  | 'deregistration_declaration_pdf'
  | 'stamped_signed_pdf';

export type CompanyDocumentType =
  | 'trade_license'
  | 'vat_certificate'
  | 'ct_certificate'
  | 'emirates_id'
  | 'passport'
  | 'moa'
  | 'bank_statement'
  | 'financial_statement'
  | 'invoice'
  | 'fta_notice'
  | 'other';

export type DocumentExpiryStatus =
  | 'valid'
  | 'expiring_30'
  | 'expiring_60'
  | 'expiring_90'
  | 'expired'
  | 'no_expiry'
  | 'renewed';
