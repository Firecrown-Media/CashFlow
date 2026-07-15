# CashTrack - Intelligent Banking Dashboard

## Overview

CashTrack is a personal finance management application that helps users track transactions, categorize spending, and analyze financial patterns. The application provides transaction import via CSV, rule-based automatic categorization, and visual analytics through charts and dashboards. It features access control through an allowed users list and integrates with OpenAI for AI-assisted transaction categorization.

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Frontend Architecture
- **Framework**: React 18 with TypeScript
- **Routing**: Wouter (lightweight React router)
- **State Management**: TanStack React Query for server state
- **UI Components**: shadcn/ui built on Radix UI primitives
- **Styling**: Tailwind CSS with custom CSS variables for theming
- **Forms**: React Hook Form with Zod validation
- **Charts**: Recharts for data visualization
- **Build Tool**: Vite with hot module replacement

The frontend follows a component-based architecture with pages located in `client/src/pages/`, reusable components in `client/src/components/`, and custom hooks in `client/src/hooks/`. Path aliases (`@/`, `@shared/`) simplify imports.

### Backend Architecture
- **Runtime**: Node.js with Express
- **Language**: TypeScript with ESM modules
- **API Design**: RESTful endpoints defined in `server/routes.ts`
- **Authentication**: Replit Auth via OpenID Connect with Passport.js
- **Session Storage**: PostgreSQL-backed sessions via connect-pg-simple

The backend serves both API routes and static files. In development, Vite middleware handles frontend assets with HMR. In production, pre-built static files are served from `dist/public`.

### Database Layer
- **Database**: PostgreSQL
- **ORM**: Drizzle ORM with drizzle-zod for schema validation
- **Schema Location**: `shared/schema.ts` contains all table definitions
- **Migrations**: Managed via `drizzle-kit push`

Core tables include:
- `transactions` - Financial transactions with date, amount, description, category
- `categories` - Spending categories (e.g., Food, Transport)
- `rules` - Keyword-based auto-categorization rules
- `allowed_users` - Email whitelist for access control
- `users` / `sessions` - Authentication state (required for Replit Auth)
- `roles` - Named roles (name unique, pages text[], isSystem) that gate page/feature access. Shared `APP_PAGES` catalog in shared/schema.ts defines the page keys (dashboard, analytics, forecast, ar-aging, ap-priority, categories, rules, subsidiaries, users). Seeded built-in roles: `admin` (full access super-role, can't be changed/deleted) and `limited` (all pages except users; pages editable but not renamable). Admins create/edit/delete custom roles (e.g. AP Team, Manager, Viewer) on the Users & Roles page. `allowed_users.role` stores a role name; changing a user's role propagates to the users table so it takes effect without re-login. Backend enforcement: `requirePageAccess` middleware in server/auth.ts maps API path prefixes to page(s) (access granted if the user's role has ANY mapped page; reference-data GETs for categories/subsidiaries always allowed; unmapped endpoints open to any authenticated user). `/api/auth/me` returns the resolved `pages` array. Frontend: useAuth exposes `canAccess(page)`; Sidebar hides inaccessible links; App.tsx `Guarded` wrapper shows an "No access" screen for blocked routes.
- `ap_aging` - Accounts Payable aging detail with override pay dates for manual scheduling and optional category field; overrides and categories are preserved across CSV re-imports by matching on vendor name + invoice number; vendor category memory assigns categories to new invoices from known vendors; supports filtering by vendor name and category; multi-select with bulk scheduled pay date updates, bulk category updates, and bulk "Pay by Credit Card" assignment (PATCH /api/ap-aging/bulk-credit-card; pick a card or "Pay with cash" to clear); bills assigned to a credit card are excluded from the cash forecast's AP outflows and instead count against that card's limit; forecast breakdown table shows AP totals broken down by category
- `ap_installments` - Payment plans: split a single AP invoice into multiple scheduled installments (payDate + amount). Keyed by normalized vendor name + invoice number so plans survive CSV re-imports independent of ap_aging row ids. Ramp sync additionally re-attaches plans whose invoice number drifted: after re-importing bills, any plan that no longer matches a bill is re-keyed (storage.rekeyApInstallments) onto the UNIQUE new bill from the same normalized vendor with the same amount (skipped if ambiguous or if the target bill already has its own plan); the sync response reports `plansReattached`. When a bill has installments, the cash forecast emits one outflow per installment (keeping the bill's category) instead of one for the whole bill; any unscheduled remainder (plan total < bill total) still falls due at the bill's normal pay date so the full balance is never dropped. Server rejects plans that exceed the bill total and non-positive amounts. AP table shows a "N-payment plan" badge and a payment-plan button that opens a dialog with manual installment rows plus a "split evenly" helper (N payments, weekly/biweekly/monthly from a start date)
- `vendor_categories` - Persistent vendor -> category memory; updating a category on any AP row upserts this table and propagates the new category to every other open bill for that vendor; CSV imports and Ramp syncs consult this table when assigning categories to new bills
- Categories page "Merge Categories" tool: merges purely by name (case-insensitive) across categories/transactions/rules/ap_aging/vendor_categories/manual_outflows/monthly_forecasts, so a merge source does NOT need a row in the categories table. Free-text labels that appear on bills/reports (e.g. the Forecast Breakdown) but were never saved as categories are surfaced as "unsaved" merge-from options via GET /api/categories/orphan-labels (storage.getOrphanCategoryLabels), letting them be merged into a real category. The "keep this category" target stays limited to saved categories.
- `monthly_forecasts` - User-entered per-month per-category forecast amounts (powers the Long-term/monthly forecast). Imported via an "Import Forecast from Excel" dialog that parses a pasted Excel block (header row of months + category rows). Forecast rows in the drilldown dialog (AR and AP) have a trash button (except the synthetic "Expected AR Collections" row) opening a confirm dialog to delete that label for the clicked period only or from all periods (DELETE /api/monthly-forecasts/by-label {label, from?, to?} on week-key range). The import dialog has a "These rows are" mode selector: "By sign" (default; positive = inflow, negative/parentheses = outflow), "All outflows" (forces every pasted number negative so positive numbers import as money out), and "All inflows" (forces positive). Saving replaces all prior monthly forecast rows.
- `ap_vendor_priorities` - AP team vendor priority flags (one row per vendor; vendorName unique, status one of critical/moderate/services_suspended, optional note). Vendor identity is matched case/whitespace-insensitively (same normalizeVendorName strategy as vendor categories/installments) so re-imports don't create duplicate flags. Powers the "AP Priority" dashboard page (sidebar nav, route /ap-priority): summary cards counting flags per status + flagged AP total, a "Flag a vendor" form that lists AP-aging vendors not yet flagged (with outstanding total + invoice count), and a table of flagged vendors sorted by severity showing an editable status dropdown, outstanding amount, invoice count, worst days-past-due, inline note, and remove. Outstanding/invoice/days-past-due metrics are rolled up live from ap_aging by normalized vendor name.
- `ar_uncollectable_customers` - Customer-level "uncollectable" flags (one row per customer; customerName unique, optional note). Customer identity is matched case/whitespace-insensitively (same normalizeVendorName strategy) so re-imports don't create duplicates and the flag survives AR CSV re-imports. When a customer is marked uncollectable, ALL of their open invoices are excluded from the cash forecast's projected AR inflows (Weekly/monthly Forecast Breakdown) — mirroring how inCollections/writtenOff invoices are excluded. The money still shows as outstanding on the AR Aging page (totals unchanged); the rows are just dimmed with an "Uncollectable" badge. Managed on the AR Aging page: each row in the customer aging matrix has a "Mark uncollectable" / "Restore" toggle button. API: GET/POST/DELETE /api/ar-uncollectable ({customerName} in body for POST/DELETE); gated by requirePageAccess for forecast + ar-aging roles
- `ap_paid_bills` - AP bills manually marked as paid (one row per bill; vendorName + invoiceNumber, matched case/whitespace-insensitively via normalizeVendorName + trimmed invoice, same identity strategy as ap_installments/vendor_categories) so the paid mark survives Ramp syncs and CSV re-imports that recreate ap_aging rows. Has a DB unique index on (vendor_name, invoice_number). When a bill is marked paid it is EXCLUDED from the cash forecast's AP outflows (even if it has a payment plan) and from the AP totals/counts on both the Cash Forecast summary card + AP table footer and the read-only AP Aging page (Total Outstanding, bucket chart, vendor matrix, open-bill count). The row still appears in the AP table/detail, just dimmed with a green "Paid" badge. Marking/unmarking happens ONLY on the Cash Forecast page AP table via a per-row toggle button (check-circle to mark, undo to unmark). API: GET/POST/DELETE /api/ap-paid ({vendorName, invoiceNumber} in body for POST/DELETE); gated by requirePageAccess for forecast roles
- `ar_aging` - Accounts Receivable aging detail for collection forecasting. Amount is taken from the signed "Total Due" column (NOT abs'd). Has an `inCollections` boolean flag set during CSV import when the numeric "Collections" aging-bucket column (variants: Collections/In Collections/Collection Status) has a value > 0. Three kinds of rows are excluded from the forecast's projected AR inflows: (a) in-collections invoices, (b) credit balances — rows whose Total Due is <= 0, which represent "Cash & Credits" credits on account rather than invoices due, and (c) invoices whose "Pub(s)" column names an excluded publication. The AR detail table dims all three, shows an "In Collections" / "Credit on account" / "Excluded Pub" badge, and shows "Excluded"/"Credit" instead of a projected collection date. The Pub(s) value is captured into `ar_aging.pubs` during import; the excluded-publication list lives in `EXCLUDED_AR_PUBS` (shared/schema.ts) with helper `isExcludedArPub()` — currently AvBuyer.com - Digital ("avbuyer.com"), GA Buyer EU - Print, and AvBuyer - Print. Matching is case/whitespace-insensitive, splits the semicolon-separated Pub(s) list, and uses prefix match (so "avbuyer.com" catches "AvBuyer.com - Digital"). These rows stay in the AR Aging page outstanding totals (like inCollections) — only forecast inflows are affected
- Dedicated "AP Aging" dashboard page (sidebar nav, route /ap-aging, page key `ap-aging`, read-only; gated by a method-aware `requirePageAccess` entry so an `ap-aging` reader role may GET /ap-aging but importing/editing AP stays on the Cash Forecast page). Mirrors the AR Aging layout for vendor bills: days past due computed live from `dueDate` vs today, bucketed Current / 1–30 / 31–60 / 61–90 / 90+. Summary cards (total outstanding, past due + %, vendor count, amount Set to Credit Card), bucket bar chart + share-of-total breakdown, a sortable vendor aging matrix (vendor rows × bucket columns + totals footer), and a searchable bill-detail table showing category and On Card / Credit badges. Bills assigned to a credit card are included in AP totals (still owed) but flagged with an "On Card" badge and summed in the "Set to Credit Card" card. The page is fully read-only: it reads the same `ap_aging` data the Cash Forecast page populates, so bills synced from Ramp (or imported via CSV) on the Cash Forecast page are picked up here automatically — there is no separate sync on this page
- Dedicated "AR Aging" dashboard page (sidebar nav, route /ar-aging, page key `ar-aging`, gated by the `requirePageAccess` map; admins auto-access, other roles need the page granted on Users & Roles) so management can view receivables by aging bucket. Days past due are computed live from `dueDate` vs today (not the stored `daysPastDue`), then bucketed Current / 1–30 / 31–60 / 61–90 / 90+. Written-off invoices are excluded from all totals/buckets (shown dimmed in the invoice detail only). Page shows summary cards (total outstanding, past due + %, customer count, in-collections total), a bucket bar chart + share-of-total breakdown, a customer aging matrix (customer rows × bucket columns + totals footer), and a searchable full invoice-detail table with In Collections / Written Off / Credit badges. Read-only (no import/edit here; AR is imported on the Cash Forecast page)
- Monthly/weekly Forecast Breakdown table: rows are grouped under two top-level collapsible master totals — "Total Inflows" (key `inflows`, sum = p.totalIn; children: AR Collections, Recurring Inflows, Forecast Inflows) and "Total Outflows" (key `outflows`, sum = p.totalOut; single child section "AP & Forecast Outflows" whose category rows blend AP bills + typed forecast outflows + manual/recurring outflow items — manual items appear as their own category rows and in the drilldown dialog as "Recurring"-badged rows with a Recurring footer subtotal; there is no separate "Other Outflows Total" section anymore). All credit card paydowns aggregate into a single "Credit Card Payments" category row; the drilldown breaks them back out per card ("Card Payment" badge, card name, pay date). Each inner subsection (AP & Forecast Outflows, Recurring/Forecast Inflows) is still independently collapsible via a chevron on its own total row (nested under the parent). Below the two master totals is a "Cash Burn (Inflows − Outflows)" row = p.net (green when positive, red when negative). The header chevron collapses/expands all groups at once (state held in a `collapsedSections` Set; `BREAKDOWN_SECTIONS` includes `inflows`, `outflows`, and all inner keys). AP total/category cells keep their drilldown click handlers.
- `expected_billings` / `billing_collection_rates` - Expected billings by month (YYYY-MM) plus a collection curve (% collected 0-11 months after the billing month, total capped at 100% by PUT /api/collection-rates). Managed on the Cash Forecast page's "Expected Billings & AR Collections" card. Computed collections (billing amount × percent per offset month) flow ADDITIVELY into the forecast as an "Expected AR Collections" line under Forecast Inflows; in weekly view they land in the week containing the 1st of the collection month, and past collection months/weeks fold into the current one. Routes gated to forecast page access.
- Cash Flow Projection chart has a third "12 Weeks" toggle (alongside Weekly/Monthly) that shows the next 12 weekly periods regardless of the table's view mode (chart-only; breakdown table keeps following viewMode)
- `manual_outflows` - Manual cash outflows not in AP (Payroll, Credit Cards, etc.); supports one-time, weekly, biweekly, monthly frequencies with optional end date
- Cash forecast supports weekly and monthly views via toggle
- Cash forecast breakdown table is transposed: rows = categories (Beginning Balance, AR Collections, AP by category, Other Outflows by name, Ending Balance), columns = periods
- Analytics page includes an "All-Time Cash Activity" line chart that shows monthly inflows and outflows across the entire transaction history (independent of the page's date/category filters, but still excluding "internal" and "owners loan" categories)
- Analytics page excludes inflows (positive amounts) from the "Line of Credit" category from every other chart and summary, and shows them separately in a dedicated "Line of Credit Activity" monthly bar chart with click-through drilldown. This chart shows two bars per month: LOC Proceeds (draws/inflows) and LOC Paydowns (outflows shown as positive magnitude), each with its own drilldown. Outflows in the LOC category (paydowns) are ALSO still included in the regular charts.
- Analytics "Income & Spending by Category" chart shows the top 10 categories plus aggregated "Other Inflows" and "Other Expenses" bars for everything outside the top 10 (or below the $5k threshold). Clicking an "Other" bar opens the drilldown with a per-category breakdown summary at the top and a category dropdown to filter the rows down to a single rolled-up category.
- Dashboard has a "Find Duplicates" tool that groups transactions by exact match on date + amount + normalized description, pre-selects all but the oldest copy in each group, and bulk-deletes the chosen rows via the existing batch delete endpoint
- Dashboard has a "Find Transfers" tool that detects probable internal transfers by pairing positive and negative amounts that match in absolute value on the same calendar day, lets the user pick a category (defaults to the existing "internal" category), and bulk-applies it to both sides of every selected pair via the existing batch update endpoint
- `bank_balance` - Current bank balance (single row, updated in place)
- `monthly_cash_balances` - User-entered month-end cash balances (one row per YYYY-MM); rendered as a third dashed line on the Analytics "All-Time Cash Activity" chart, managed via an inline form on that same card
- `weekly_forecasts` - User-entered per-category weekly forecast amounts (weekStart YYYY-MM-DD Monday + categoryId + amount, unique on (weekStart, categoryId)); powers the Analytics "Forecast vs Actual (Weekly)" card which shows a grouped bar chart (Forecast vs Actual per category) for a selected week with a category filter, plus an editable table of every category with forecast input, actual (sum of |amount| for transactions in that week), and color-coded variance
- AP Aging supports a "Sync from Ramp" button that pulls open bills from the Ramp Developer API (requires `RAMP_CLIENT_ID` / `RAMP_CLIENT_SECRET` secrets and the `bills:read` scope), replacing the current AP table while preserving user-set scheduled pay dates and categories on matching vendor + invoice number
- `ar_customer_history` - Per-customer "Average Days to Pay" (counted FROM the invoice date). Imported via a SEPARATE "Import Avg Days to Pay" CSV button in the Accounts Receivable Aging section on the Cash Forecast page (POST /api/ar-customer-history/import; multer + PapaParse; clears + upserts customerName/avgDaysToPay with header aliases like "Average Days to Pay"/"Avg Days to Pay"/"Days to Pay"/"ADP"; optional invoiceCount). Both this table and `ar_aging` carry an optional `companyId`: the avg-days report supplies it via an "ID" column and the aging report via a "Company ID" column (each with a few aliases). The forecast matches uploaded avg-days to aging invoices by `companyId` first (case/whitespace-insensitive), falling back to normalized customer name when either side lacks an id — this survives slightly different customer names between the two reports. Because company id is the identity, avg-days rows are keyed/upserted on companyId when present (customer name is no longer unique), so two customers sharing a name but with different ids stay separate. This is a second importer alongside the aging-detail importer ("Import Aging") in that same section; the two are independent. AR collections are projected as `projectedCollectionDate = invoiceDate + avgDaysToPay`, and any customer NOT present in the uploaded summary defaults to net 30 (invoiceDate + 30); past-due projections are clamped to today. The Forecast page keeps a read-only "Customer Payment History" card (shown only when data exists) listing the uploaded averages. The AR Aging page stays clean/read-only (derived only from the aging detail) and has no avg-days UI. Importing the aging detail does NOT recompute these averages. The legacy `/api/ar-customer-history/calculate` endpoint still exists but is unused
- `cash_forecasts` / `cash_forecast_adjustments` - Legacy forecast scenarios with manual adjustments

### Shared Code
The `shared/` directory contains code used by both frontend and backend:
- `schema.ts` - Database schema and Zod validation schemas
- `routes.ts` - API route definitions with request/response types
- `models/` - Additional model definitions (auth, chat)

### Replit Integrations
Located in `server/replit_integrations/`:
- **auth/**: Replit OAuth authentication setup
- **batch/**: Rate-limited batch processing utilities for LLM calls
- **chat/**: Conversation storage for AI chat features
- **image/**: Image generation via OpenAI API

## External Dependencies

### Database
- **PostgreSQL**: Primary data store, connection via `DATABASE_URL` environment variable

### Authentication
- **No authentication required** - The application is open access without login

### AI Services
- **OpenAI API**: Used for AI-assisted categorization and image generation
  - `AI_INTEGRATIONS_OPENAI_API_KEY`: API key
  - `AI_INTEGRATIONS_OPENAI_BASE_URL`: API endpoint (Replit AI Integrations)

### Frontend Libraries
- **Radix UI**: Accessible UI primitives (dialog, dropdown, toast, etc.)
- **TanStack Query**: Data fetching and caching
- **Recharts**: Chart components
- **date-fns**: Date formatting utilities

### Development Tools
- **Vite**: Development server and bundler
- **esbuild**: Production build for server code
- **drizzle-kit**: Database schema management