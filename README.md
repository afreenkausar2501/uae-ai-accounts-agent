# UAE AI Accounts Department Agent
#AfreenKausar
A production-oriented, AI-powered Accounts and Tax Compliance Management System designed for accounting and tax consultancy firms operating in the **United Arab Emirates (UAE)**, backed by **Supabase PostgreSQL**, **Row Level Security (RLS)**, and **Supabase Storage**.

## Key Capabilities

- **15 Independent Accounting & Tax Compliance Modules**:
  1. **Data Entry** (`data-entry`): UAE companies (TRN, Trade License, Emirate), financial records (5% VAT / zero-rated / exempt), customers, suppliers, and Excel/CSV/PDF/Image AI-assisted extraction + bulk import.
  2. **Data Verification** (`data-verification`): UAE TRN format validation (`100XXXXXXXXXXXX`), mandatory field checks, duplicate detection, uploaded document cross-checking, statistical/AI anomaly detection, PDF verification reports, and status management (`Verified`, `Rejected`, `Pending Review`).
  3. **Bank Reconciliation** (`bank-reconciliation`): Upload CSV, Excel, PDF, or image statements, auto-match debits/credits against accounting ledgers, detect duplicates & amount/date mismatches, manual matching, relational `reconciliation_matches`, PDF reports, and Admin approval.
  4. **Invoice Creation** (`invoice-creation`): Compliant UAE Tax Invoices (`invoices` + normalized `invoice_items`) with auto-numbering, TRN fields, discounts, configurable VAT rates (including standard 5%), PDF generation, history, and approval-gated issuance (`draft` -> `pending_approval` -> `approved` -> `issued`).
  5. **VAT Registration Declaration** (`vat-declaration`): Taxable turnover calculation, eligibility check against UAE thresholds (`AED 375,000` mandatory / `AED 187,500` voluntary), document checklist, AI review, PDF export, and Admin approval before finalization.
  6. **VAT Registration** (`vat-registration`): Case management, business & IBAN verification, FTA reference & TRN tracking, application PDF reports, and Admin approval gate.
  7. **Checking VAT Filing Company** (`vat-filing`): Compare VAT return declarations vs accounting ledgers, validate 5% VAT math, highlight missing invoices, generate PDF review reports, and require Admin approval before filing.
  8. **Checking CT Filing Company** (`ct-filing`): UAE Corporate Tax calculations (`0%` up to `AED 375,000`, `9%` above), 50% entertainment expense disallowance, non-deductible add-backs, Small Business Relief eligibility (`<= AED 3,000,000`), missing documents check, and Admin approval.
  9. **Finding Expiry Documents** (`expiry-documents`): Upload Trade Licenses, VAT & CT certificates, extract expiry dates via OCR/PDF parsing, track expired and 30/60/90-day expiring documents, dashboard alerts, and PDF reports.
  10. **CT Registration** (`ct-registration`): Corporate Tax registration cases, mandatory checks, declaration generation, status tracking, and Admin approval gate.
  11. **Creating Compliance** (`compliance`): Company-wise VAT, Corporate Tax, and Trade License compliance checklists, compliance calendars, overdue task detection, and PDF reports.
  12. **Tax Reconsideration Letter for FTA** (`fta-reconsideration`): Formal FTA reconsideration letter drafting (LLM-assisted when configured or structured template fallback), Admin editing with version history, PDF export, and Admin approval gate.
  13. **De-Registration** (`deregistration`): VAT & Corporate Tax deregistration eligibility evaluation, outstanding obligation checks, missing documents detection, and Admin approval.
  14. **Declaration for De-Registration** (`deregistration-declaration`): Auto-generated deregistration declarations with final turnover/assets/liabilities, Admin editing, PDF export, and approval-gated finalization.
  15. **Create Stamp and Sign** (`stamp-sign`): Separate `company_stamps` and `company_signatures` tables backed by private `authorized-stamps` bucket, PDF placement via `pdf-lib`, versioned signed PDFs, and strict safeguard blocking unapproved or fabricated signatures.

- **Central AI Accounts Agent**: Understands natural-language instructions, routes to the correct module, extracts data from uploaded PDF/Excel/CSV/Image files, detects missing fields and inconsistencies, and persists `ai_conversations`, `ai_messages`, and `ai_actions`.
- **31 Normalized PostgreSQL Tables** (`supabase/migrations/`): UUID primary keys, foreign key constraints, `NUMERIC(14,2)` financial precision, `CHECK` constraints, indexes, `updated_at` triggers, PostgreSQL RPC transaction helpers, RLS policies (`is_active_admin()`), and soft deletion (`deleted_at`).

---

## Technology Stack

- **Frontend**: React 18, TypeScript, Vite, Tailwind CSS, React Router, Axios, Lucide Icons, `@supabase/supabase-js`
- **Backend**: Node.js, Express.js, TypeScript, `@supabase/supabase-js`, Zod, JWT (`jsonwebtoken`), `bcryptjs`, Helmet, Rate Limiting
- **Database & Storage**: Supabase PostgreSQL + Private Supabase Storage Buckets (`company-documents`, `generated-documents`, `authorized-stamps`)
- **Document Processing & PDF**: `pdf-parse`, `tesseract.js` (OCR), `xlsx`, `csv-parse`, `pdfkit`, `pdf-lib`
- **AI Integration**: Configurable LLM Provider (`openai`, `gemini`, `anthropic`, `ollama`) with honest status reporting and deterministic rule-based fallback when unconfigured

---

## Project Setup & Supabase Installation

### Windows Quick Start (PowerShell)

If PowerShell blocks `npm` with an execution policy error (`running scripts is disabled on this system`), run this once in PowerShell (or use `npm.cmd` instead of `npm`):

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

Then follow these steps in the project root (`uae-ai-accounts-agent`):

1. **Install dependencies:**
   ```powershell
   npm install
   npm run install:all
   ```
2. **Create your `.env` file:**
   ```powershell
   Copy-Item .env.example .env
   ```
   Open `.env` and fill in:
   - `SUPABASE_URL` (Supabase Dashboard → **Project Settings** → **Data API** → Project URL)
   - `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEY` for `sb_publishable_...` keys)
   - `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY` for `sb_secret_...` keys — never put this in frontend variables)
   - `DATABASE_URL` (Supabase Dashboard → **Connect** → **Session pooler** URI — recommended because many home networks lack IPv6 for the direct connection)
   - Change `JWT_SECRET` and `ADMIN_PASSWORD` from their default values
3. **Validate your `.env` setup:**
   ```powershell
   npm run check:env
   ```
4. **Create all 31 PostgreSQL tables, RLS policies, and storage buckets automatically:**
   ```powershell
   npm run db:migrate
   ```
5. **Create the initial Admin user & start the app:**
   ```powershell
   npm run seed
   npm run dev
   ```
   *(Both `npm run seed` and `npm run dev` run `npm run check:env` automatically before starting.)*

### Manual / Mac / Linux Setup

### 1. Apply SQL Migrations to Supabase

You can either run `npm run db:migrate` (uses `DATABASE_URL` from `.env` and tracks applied files in `public.schema_migrations`) or run the three SQL files manually in order using the Supabase SQL Editor:

1. `supabase/migrations/202612140001_initial_schema.sql` — 31 normalized tables, constraints, indexes, and triggers
2. `supabase/migrations/202612140002_rpc_and_views.sql` — Transactional RPC functions & monthly financial summary function
3. `supabase/migrations/202612140003_rls_and_storage.sql` — Row Level Security policies on all 31 tables + private Storage buckets

### 2. Configure Environment Variables

Copy `.env.example` to `.env` in the project root:

```bash
cp .env.example .env
```

Set:
- `SUPABASE_URL`: Your Supabase project URL
- `SUPABASE_ANON_KEY` or `SUPABASE_PUBLISHABLE_KEY`: Legacy `anon` JWT or new `sb_publishable_...` key
- `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY`: Server-side `service_role` JWT or new `sb_secret_...` key (**never expose in frontend code**)
- `DATABASE_URL`: Supabase **Session pooler** Postgres connection string (used by `npm run db:migrate`)
- `VITE_SUPABASE_URL` & `VITE_SUPABASE_ANON_KEY` (or `VITE_SUPABASE_PUBLISHABLE_KEY`) (optional frontend public client)
- `STORAGE_DRIVER=local` (easiest default for local dev) or `supabase` (private cloud buckets)
- `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`
- *(Optional)* AI key (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, or `OLLAMA_BASE_URL`). Without an AI key, the app runs in rule-based fallback mode and displays an **"AI not configured"** status badge in the UI.

### 3. Install Dependencies, Seed Admin & Run

```bash
npm run install:all
npm install
npm run seed
npm run dev
```

- Frontend runs on `http://localhost:5173`
- Backend API runs on `http://localhost:5000`

### 4. Migrating Legacy MongoDB JSON Backups (Optional)

If you have an exported MongoDB backup JSON (`server/storage/backups/uae-accounts-backup-*.json`), import it into Supabase with deterministic ObjectId-to-UUID mapping:

```bash
npx tsx server/src/scripts/migrateMongoToSupabase.ts ./server/storage/backups/<backup-file>.json
```

---

## Testing

```bash
npm test
```

Server integration tests execute the real `supabase/migrations/202612140001_initial_schema.sql` DDL inside an in-memory PostgreSQL engine (`pg-mem`) to validate constraints, foreign keys, all 15 modules, auth, approvals, AI routing, and backup/migration scripts without requiring external credentials.
