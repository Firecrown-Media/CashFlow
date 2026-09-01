import { pgTable, text, serial, integer, boolean, timestamp, numeric, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { relations, sql } from "drizzle-orm";

// Export auth schema
export * from "./models/auth";

export const categories = pgTable("categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
});

export const subsidiaries = pgTable("subsidiaries", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
});

// Legal entities whose cash is tracked separately (Firecrown Media Inc,
// Montague Jetson, Avbuyer, ...). Seeded/synced from Ramp's entities endpoint
// (rampEntityId) but rows can also be created manually. Exactly one entity is
// the DEFAULT: any cash row whose entity_id is null (pre-existing data) belongs
// to it. `active: false` hides an entity from selectors without deleting data.
export const entities = pgTable("entities", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  rampEntityId: text("ramp_entity_id").unique(),
  isDefault: boolean("is_default").notNull().default(false),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertEntitySchema = createInsertSchema(entities).omit({ id: true, createdAt: true }).extend({
  name: z.string().min(1, "Entity name is required"),
  rampEntityId: z.string().nullable().optional(),
  isDefault: z.boolean().optional(),
  active: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});
export type Entity = typeof entities.$inferSelect;
export type InsertEntity = z.infer<typeof insertEntitySchema>;

export const transactions = pgTable("transactions", {
  id: serial("id").primaryKey(),
  date: timestamp("date").notNull(),
  amount: numeric("amount").notNull(), // using numeric for money
  description: text("description").notNull(),
  categoryId: integer("category_id").references(() => categories.id),
  subsidiaryId: integer("subsidiary_id").references(() => subsidiaries.id),
  type: text("type").default("outflow").notNull(), // inflow or outflow
  status: text("status").default("uncategorized").notNull(), // uncategorized, categorized
});

export const rules = pgTable("rules", {
  id: serial("id").primaryKey(),
  keyword: text("keyword").notNull(), // pattern to match in description
  categoryId: integer("category_id").references(() => categories.id).notNull(),
});

// Relations
export const transactionsRelations = relations(transactions, ({ one }) => ({
  category: one(categories, {
    fields: [transactions.categoryId],
    references: [categories.id],
  }),
  subsidiary: one(subsidiaries, {
    fields: [transactions.subsidiaryId],
    references: [subsidiaries.id],
  }),
}));

export const rulesRelations = relations(rules, ({ one }) => ({
  category: one(categories, {
    fields: [rules.categoryId],
    references: [categories.id],
  }),
}));

export const subsidiariesRelations = relations(subsidiaries, ({ many }) => ({
  transactions: many(transactions),
}));

// Schemas
export const insertCategorySchema = createInsertSchema(categories).omit({ id: true });
export const insertSubsidiarySchema = createInsertSchema(subsidiaries).omit({ id: true });
export const insertTransactionSchema = createInsertSchema(transactions).omit({ id: true }).extend({
  amount: z.string().or(z.number()).transform(val => val.toString()),
  date: z.string().or(z.date()).transform(val => new Date(val)),
  type: z.enum(["inflow", "outflow"]).default("outflow").optional(),
  status: z.enum(["categorized", "uncategorized"]).optional(),
  subsidiaryId: z.number().nullable().optional(),
});
export const insertRuleSchema = createInsertSchema(rules).omit({ id: true });

// Types
export type Category = typeof categories.$inferSelect;
export type InsertCategory = z.infer<typeof insertCategorySchema>;

export type Subsidiary = typeof subsidiaries.$inferSelect;
export type InsertSubsidiary = z.infer<typeof insertSubsidiarySchema>;

export type Transaction = typeof transactions.$inferSelect;
export type InsertTransaction = z.infer<typeof insertTransactionSchema>;

export type Rule = typeof rules.$inferSelect;
export type InsertRule = z.infer<typeof insertRuleSchema>;

// Catalog of pages/features that roles can grant access to. Keys are stable;
// labels are shown in the UI. Shared by client (nav/guards) and server (perms).
export const APP_PAGES = [
  { key: "dashboard", label: "Dashboard" },
  { key: "analytics", label: "Analytics" },
  { key: "forecast", label: "Cash Forecast" },
  { key: "must-pay-forecast", label: "Must-Pay Forecast" },
  { key: "ar-aging", label: "AR Aging" },
  { key: "ap-aging", label: "AP Aging" },
  { key: "ap-priority", label: "AP Priority" },
  { key: "available-credit", label: "Available Credit" },
  { key: "motion-museum", label: "Motion Museum" },
  { key: "categories", label: "Categories" },
  { key: "rules", label: "Rules engine" },
  { key: "subsidiaries", label: "Subsidiaries" },
  { key: "users", label: "Users & Roles" },
] as const;
export type AppPageKey = (typeof APP_PAGES)[number]["key"];
export const APP_PAGE_KEYS: string[] = APP_PAGES.map((p) => p.key);

// Bills whose category is "Motion Museum" (case/whitespace-insensitive) are
// tracked on their own dedicated page and excluded from the main AP Aging page
// and the cash forecast breakdown.
export const MOTION_MUSEUM_CATEGORY = "Motion Museum";
export function isMotionMuseumCategory(category: string | null | undefined): boolean {
  return (category || "").trim().replace(/\s+/g, " ").toLowerCase() === "motion museum";
}

// Named roles. Each role grants access to a set of pages. The "admin" role is a
// built-in super-role with full access (it does not need rows in `pages`).
export const roles = pgTable("roles", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  pages: text("pages").array().notNull().default(sql`'{}'::text[]`),
  isSystem: boolean("is_system").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertRoleSchema = createInsertSchema(roles).omit({ id: true, createdAt: true }).extend({
  name: z.string().min(1, "Role name is required"),
  pages: z.array(z.enum(APP_PAGE_KEYS as [string, ...string[]])).default([]),
});
export type Role = typeof roles.$inferSelect;
export type InsertRole = z.infer<typeof insertRoleSchema>;

// Allowed users table - only these emails can sign in. `role` stores a role name
// ("admin" is the built-in super-role; others reference roles.name).
export const allowedUsers = pgTable("allowed_users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  role: text("role").default("admin").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAllowedUserSchema = createInsertSchema(allowedUsers).omit({ id: true, createdAt: true }).extend({
  email: z.string().email(),
  role: z.string().min(1).default("admin").optional(),
});
export type AllowedUser = typeof allowedUsers.$inferSelect;
export type InsertAllowedUser = z.infer<typeof insertAllowedUserSchema>;

// Cash Forecast tables
export const cashForecasts = pgTable("cash_forecasts", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  openingBalance: numeric("opening_balance").notNull().default("0"),
  startDate: timestamp("start_date").notNull(),
  horizonWeeks: integer("horizon_weeks").notNull().default(12),
  lookbackWeeks: integer("lookback_weeks").notNull().default(12),
  subsidiaryId: integer("subsidiary_id").references(() => subsidiaries.id),
  isPrimary: boolean("is_primary").default(false),
});

export const cashForecastAdjustments = pgTable("cash_forecast_adjustments", {
  id: serial("id").primaryKey(),
  forecastId: integer("forecast_id").references(() => cashForecasts.id).notNull(),
  label: text("label").notNull(),
  effectiveDate: timestamp("effective_date").notNull(),
  amount: numeric("amount").notNull(),
  recurrence: text("recurrence").default("once"), // once, weekly, monthly
  recurrenceCount: integer("recurrence_count").default(1),
  categoryId: integer("category_id").references(() => categories.id),
  isActive: boolean("is_active").default(true),
});

// Cash Forecast Relations
export const cashForecastsRelations = relations(cashForecasts, ({ one, many }) => ({
  subsidiary: one(subsidiaries, {
    fields: [cashForecasts.subsidiaryId],
    references: [subsidiaries.id],
  }),
  adjustments: many(cashForecastAdjustments),
}));

export const cashForecastAdjustmentsRelations = relations(cashForecastAdjustments, ({ one }) => ({
  forecast: one(cashForecasts, {
    fields: [cashForecastAdjustments.forecastId],
    references: [cashForecasts.id],
  }),
  category: one(categories, {
    fields: [cashForecastAdjustments.categoryId],
    references: [categories.id],
  }),
}));

// Cash Forecast Schemas
export const insertCashForecastSchema = createInsertSchema(cashForecasts).omit({ id: true }).extend({
  openingBalance: z.string().or(z.number()).transform(val => val.toString()),
  startDate: z.string().or(z.date()).transform(val => new Date(val)),
});
export const insertCashForecastAdjustmentSchema = createInsertSchema(cashForecastAdjustments).omit({ id: true }).extend({
  amount: z.string().or(z.number()).transform(val => val.toString()),
  effectiveDate: z.string().or(z.date()).transform(val => new Date(val)),
});

// Cash Forecast Types
export type CashForecast = typeof cashForecasts.$inferSelect;
export type InsertCashForecast = z.infer<typeof insertCashForecastSchema>;
export type CashForecastAdjustment = typeof cashForecastAdjustments.$inferSelect;
export type InsertCashForecastAdjustment = z.infer<typeof insertCashForecastAdjustmentSchema>;

// AP Aging table
export const apAging = pgTable("ap_aging", {
  id: serial("id").primaryKey(),
  // Owning entity (null = default entity, for pre-existing rows)
  entityId: integer("entity_id"),
  vendorName: text("vendor_name").notNull(),
  invoiceNumber: text("invoice_number").notNull(),
  invoiceDate: timestamp("invoice_date").notNull(),
  dueDate: timestamp("due_date").notNull(),
  amount: numeric("amount").notNull(),
  category: text("category"),
  overridePayDate: timestamp("override_pay_date"),
  // When set, this bill is charged to a credit card: it is removed from the
  // cash forecast outflows and counts against that card's available limit.
  creditCardId: integer("credit_card_id"),
  status: text("status").notNull().default("pending"),
  importBatchId: text("import_batch_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

// AP Installments table (payment plans): split one AP invoice into multiple
// scheduled payments. Keyed by vendor + invoice number so they survive CSV
// re-imports, independent of ap_aging row ids.
export const apInstallments = pgTable("ap_installments", {
  id: serial("id").primaryKey(),
  vendorName: text("vendor_name").notNull(),
  invoiceNumber: text("invoice_number").notNull(),
  payDate: timestamp("pay_date").notNull(),
  amount: numeric("amount").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

// AR Aging table
export const arAging = pgTable("ar_aging", {
  id: serial("id").primaryKey(),
  customerName: text("customer_name").notNull(),
  companyId: text("company_id"),
  invoiceNumber: text("invoice_number").notNull(),
  invoiceDate: timestamp("invoice_date").notNull(),
  dueDate: timestamp("due_date").notNull(),
  amount: numeric("amount").notNull(),
  daysPastDue: integer("days_past_due").default(0),
  status: text("status").notNull().default("open"),
  inCollections: boolean("in_collections").default(false),
  writtenOff: boolean("written_off").default(false),
  pubs: text("pubs"),
  importBatchId: text("import_batch_id"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Publications (from the AR aging "Pub(s)" column) whose invoices are excluded
// from the cash forecast's projected AR inflows. The money still shows as
// outstanding on the AR Aging page; it just isn't expected to be collected.
// Matching is case/whitespace-insensitive; a "Pub(s)" cell may list several
// publications separated by ";" and a line is excluded if ANY of them matches.
export const EXCLUDED_AR_PUBS = [
  "avbuyer.com",
  "ga buyer eu - print",
  "avbuyer - print",
] as const;

export function isExcludedArPub(pubs: string | null | undefined): boolean {
  if (!pubs) return false;
  const segments = pubs
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);
  return segments.some((seg) =>
    EXCLUDED_AR_PUBS.some((target) => seg === target || seg.startsWith(target)),
  );
}

// Customer-level "uncollectable" flags. When a customer is marked uncollectable,
// ALL of their open AR invoices are excluded from the cash forecast's projected
// inflows (the money is still shown as outstanding on the AR Aging page, just not
// expected to be collected). Keyed by customer name and matched
// case/whitespace-insensitively (same identity strategy as AP vendors) so the
// flag survives AR CSV re-imports.
export const arUncollectableCustomers = pgTable("ar_uncollectable_customers", {
  id: serial("id").primaryKey(),
  customerName: text("customer_name").notNull().unique(),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow(),
});

// AP bills manually marked as paid. Keyed by vendor + invoice number (matched
// case/whitespace-insensitively, same identity strategy as AP installments) so
// the paid mark survives Ramp syncs and CSV re-imports that recreate ap_aging
// rows. A paid bill is excluded from the cash forecast's AP outflows.
export const apPaidBills = pgTable("ap_paid_bills", {
  id: serial("id").primaryKey(),
  vendorName: text("vendor_name").notNull(),
  invoiceNumber: text("invoice_number").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  vendorInvoiceUnique: uniqueIndex("ap_paid_bills_vendor_invoice_uniq").on(table.vendorName, table.invoiceNumber),
}));

// Cumulative partial payments applied to an AP bill. Keyed by vendor + invoice
// number (matched case/whitespace-insensitively, same identity strategy as
// ap_paid_bills) so the paid-so-far amount survives Ramp syncs and CSV
// re-imports. The bill's remaining balance (amount - amountPaid) is what flows
// into the cash forecast and AP Aging totals.
export const apPartialPayments = pgTable("ap_partial_payments", {
  id: serial("id").primaryKey(),
  vendorName: text("vendor_name").notNull(),
  invoiceNumber: text("invoice_number").notNull(),
  amountPaid: numeric("amount_paid", { precision: 12, scale: 2 }).notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  vendorInvoiceUnique: uniqueIndex("ap_partial_payments_vendor_invoice_uniq").on(table.vendorName, table.invoiceNumber),
}));

// AP bills flagged as "must pay" — outflows that absolutely have to be funded.
// Keyed by vendor + invoice number (matched case/whitespace-insensitively, same
// identity strategy as ap_paid_bills) so the flag survives Ramp syncs and CSV
// re-imports. Powers the two-tier ending balance in the cash forecast.
export const apMustPayBills = pgTable("ap_must_pay_bills", {
  id: serial("id").primaryKey(),
  vendorName: text("vendor_name").notNull(),
  invoiceNumber: text("invoice_number").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  vendorInvoiceUnique: uniqueIndex("ap_must_pay_bills_vendor_invoice_uniq").on(table.vendorName, table.invoiceNumber),
}));

// Typed-forecast outflow labels flagged as "must pay" (e.g. Payroll). Matched
// case/whitespace-insensitively against monthly_forecasts labels.
export const mustPayLabels = pgTable("must_pay_labels", {
  id: serial("id").primaryKey(),
  label: text("label").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow(),
});

// Whole categories flagged as "must pay" (e.g. Payroll): every outflow in a
// flagged category (AP bills, manual items, typed forecast rows) counts as
// must-pay. Matched case/whitespace-insensitively.
export const mustPayCategories = pgTable("must_pay_categories", {
  id: serial("id").primaryKey(),
  categoryName: text("category_name").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow(),
});

// Credit Cards: each card has a total credit limit and a current balance
// already used. Available credit = creditLimit - currentBalance - (sum of AP
// bills charged to this card). Bills charged to a card are removed from the
// cash forecast outflows and instead consume the card's available limit.
export const creditCards = pgTable("credit_cards", {
  id: serial("id").primaryKey(),
  // Owning entity (null = default entity). Card payments follow the card.
  entityId: integer("entity_id"),
  name: text("name").notNull(),
  creditLimit: numeric("credit_limit").notNull().default("0"),
  currentBalance: numeric("current_balance").notNull().default("0"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Bank Balance table — one row per entity (entity_id 0 = default entity, the
// pre-existing single row). "All entities" starting cash = sum of rows.
export const bankBalance = pgTable("bank_balance", {
  id: serial("id").primaryKey(),
  entityId: integer("entity_id").notNull().default(0),
  amount: numeric("amount").notNull().default("0"),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  entityUnique: uniqueIndex("bank_balance_entity_uniq").on(table.entityId),
}));

// Must-Pay Forecast settings (single row): conservative flat weekly inflow assumption
export const mustPaySettings = pgTable("must_pay_settings", {
  id: serial("id").primaryKey(),
  weeklyInflow: numeric("weekly_inflow").notNull().default("875000"),
});

// Per-week inflow overrides for the Must-Pay Forecast (weekStart = YYYY-MM-DD)
export const mustPayWeekInflows = pgTable("must_pay_week_inflows", {
  id: serial("id").primaryKey(),
  weekStart: text("week_start").notNull().unique(),
  amount: numeric("amount").notNull(),
});

// Login audit trail: one row per successful sign-in.
export const loginEvents = pgTable("login_events", {
  id: serial("id").primaryKey(),
  email: text("email").notNull(),
  name: text("name"),
  ip: text("ip"),
  userAgent: text("user_agent"),
  loggedInAt: timestamp("logged_in_at").defaultNow().notNull(),
});

// Stable identity key for first-seen tracking. Normally normalized
// `vendor||invoice`, but bills with a missing invoice number ("N/A") would all
// collapse onto one key per vendor — so those fall back to invoice + due dates
// as discriminators (stable across re-syncs, unlike amount which Ramp nets
// down as payments apply).
export function billFirstSeenKey(
  vendorName: string,
  invoiceNumber: string,
  invoiceDate: string | Date,
  dueDate: string | Date,
): string {
  const vendor = (vendorName || "").trim().replace(/\s+/g, " ").toLowerCase();
  const inv = (invoiceNumber || "").trim();
  if (inv && inv !== "N/A") return `${vendor}||${inv}`;
  const day = (d: string | Date) => {
    const dt = new Date(d);
    return isNaN(dt.getTime()) ? "?" : dt.toISOString().slice(0, 10);
  };
  return `${vendor}||N/A||${day(invoiceDate)}||${day(dueDate)}`;
}

// User-chosen entity overrides for AP bills. Keyed by vendor + invoice number
// (the same stable identity used by ap_paid_bills, ap_partial_payments, etc.)
// so the override survives Ramp syncs and CSV re-imports that recreate ap_aging
// rows. When a row exists here, it wins over Ramp's auto-assigned entity.
// Deleting the row returns the bill to Ramp's entity assignment.
export const apEntityOverrides = pgTable("ap_entity_overrides", {
  id: serial("id").primaryKey(),
  vendorName: text("vendor_name").notNull(),
  invoiceNumber: text("invoice_number").notNull(),
  entityId: integer("entity_id").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  vendorInvoiceUnique: uniqueIndex("ap_entity_overrides_vendor_invoice_uniq").on(table.vendorName, table.invoiceNumber),
}));
export type ApEntityOverride = typeof apEntityOverrides.$inferSelect;

// First-seen tracking for AP bills. Ramp syncs / CSV imports clear and reload
// ap_aging, so this separate table remembers when each bill (vendor+invoice
// key) was FIRST imported. Rows are never cleared by imports.
export const billFirstSeen = pgTable("bill_first_seen", {
  id: serial("id").primaryKey(),
  // Normalized `${vendor}||${invoice}` key, consistent with override restore.
  billKey: text("bill_key").notNull().unique(),
  firstSeenAt: timestamp("first_seen_at").defaultNow().notNull(),
});

// Single-row marker: when the user last clicked "Mark all reviewed" on the
// new-bills review list.
export const apReviewSettings = pgTable("ap_review_settings", {
  id: serial("id").primaryKey(),
  lastReviewedAt: timestamp("last_reviewed_at"),
});

// Motion Museum line of credit: single-row settings (credit limit) plus a
// ledger of draws and repayments. Drawn = sum(draws) - sum(repayments);
// available = limit - drawn.
export const mmLocSettings = pgTable("mm_loc_settings", {
  id: serial("id").primaryKey(),
  creditLimit: numeric("credit_limit").notNull().default("0"),
});

export const mmLocDraws = pgTable("mm_loc_draws", {
  id: serial("id").primaryKey(),
  date: text("date").notNull(), // YYYY-MM-DD
  amount: numeric("amount").notNull(),
  type: text("type").notNull().default("draw"), // "draw" | "repayment"
  note: text("note"),
});

// Lines of credit (general, entity-scoped). The legacy Motion Museum LOC
// (mm_loc_settings + mm_loc_draws) is migrated into these tables on startup —
// see server/routes.ts migrateMotionMuseumLoc(). Drawn = sum(draws) −
// sum(repayments); available = limit − drawn.
export const linesOfCredit = pgTable("lines_of_credit", {
  id: serial("id").primaryKey(),
  // Owning entity (null = default entity).
  entityId: integer("entity_id"),
  name: text("name").notNull(),
  creditLimit: numeric("credit_limit").notNull().default("0"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const locEntries = pgTable("loc_entries", {
  id: serial("id").primaryKey(),
  locId: integer("loc_id").notNull(),
  date: text("date").notNull(), // YYYY-MM-DD
  amount: numeric("amount").notNull(),
  type: text("type").notNull().default("draw"), // "draw" | "repayment"
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow(),
});

// One-row-per-completed-migration markers (key = migration id). Keeps startup
// data migrations idempotent even if the migrated rows are later renamed or
// deleted by the user.
export const migrationFlags = pgTable("migration_flags", {
  key: text("key").primaryKey(),
  completedAt: timestamp("completed_at").defaultNow(),
});

export const insertLineOfCreditSchema = createInsertSchema(linesOfCredit).omit({ id: true, createdAt: true }).extend({
  name: z.string().min(1, "Name is required"),
  creditLimit: z.string().or(z.number()).transform(val => val.toString()),
  entityId: z.number().int().nullable().optional(),
});
export const insertLocEntrySchema = createInsertSchema(locEntries).omit({ id: true, createdAt: true }).extend({
  locId: z.number().int(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  amount: z.string().or(z.number()).transform(val => val.toString()).refine(val => Number(val) > 0, "Amount must be greater than 0"),
  type: z.enum(["draw", "repayment"]).default("draw"),
  note: z.string().optional().nullable(),
});
export type LineOfCredit = typeof linesOfCredit.$inferSelect;
export type InsertLineOfCredit = z.infer<typeof insertLineOfCreditSchema>;
export type LocEntry = typeof locEntries.$inferSelect;
export type InsertLocEntry = z.infer<typeof insertLocEntrySchema>;

// Month-end cash balances (one row per month)
export const monthlyCashBalances = pgTable("monthly_cash_balances", {
  id: serial("id").primaryKey(),
  month: text("month").notNull().unique(), // YYYY-MM
  amount: numeric("amount").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Vendor Category memory (sticky vendor -> category for AP)
export const vendorCategories = pgTable("vendor_categories", {
  id: serial("id").primaryKey(),
  vendorName: text("vendor_name").notNull().unique(),
  category: text("category").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// AP Vendor Priority flags: the AP team flags a vendor (e.g. when the vendor is
// reaching out about overdue invoices) and assigns a priority status. One row
// per vendor.
export const apVendorPriorities = pgTable("ap_vendor_priorities", {
  id: serial("id").primaryKey(),
  vendorName: text("vendor_name").notNull().unique(),
  status: text("status").notNull(), // critical | moderate | services_suspended
  note: text("note"),
  // Optional specific open invoices the vendor is inquiring about. When set, the
  // AP Priority page scopes the flag to those invoices' amount/due date instead
  // of the vendor's entire open balance. Null/empty = whole vendor balance.
  // Stored as a JSON-encoded string[] in a plain text column (the storage layer
  // encodes/decodes it) so the schema stays compatible with the original text
  // column in production and publishing never needs a risky text -> text[] cast.
  invoiceNumbers: text("invoice_numbers"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// AR Customer History table (avg days to pay per customer)
// Per-customer entity assignment for AR. AR CSV imports have no entity column,
// so entity membership is a persistent per-customer mapping (survives
// re-imports). Customers without a mapping belong to the default entity.
export const arCustomerEntities = pgTable("ar_customer_entities", {
  id: serial("id").primaryKey(),
  customerName: text("customer_name").notNull().unique(),
  entityId: integer("entity_id").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export type ArCustomerEntity = typeof arCustomerEntities.$inferSelect;

// Per-publication entity assignment for AR. Takes precedence over the
// per-customer mapping: an invoice whose "pubs" matches a mapped publication
// belongs to that entity regardless of who the customer is.
export const arPubEntities = pgTable("ar_pub_entities", {
  id: serial("id").primaryKey(),
  pubName: text("pub_name").notNull().unique(),
  entityId: integer("entity_id").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export type ArPubEntity = typeof arPubEntities.$inferSelect;

export const arCustomerHistory = pgTable("ar_customer_history", {
  id: serial("id").primaryKey(),
  customerName: text("customer_name").notNull(),
  companyId: text("company_id"),
  avgDaysToPay: integer("avg_days_to_pay").notNull().default(30),
  invoiceCount: integer("invoice_count").notNull().default(0),
  lastUpdated: timestamp("last_updated").defaultNow(),
});

// Weekly per-category forecast values for Forecast vs Actual comparison.
// Legacy rows belong to the default entity (0); non-default entities keep
// independent manual snapshots for subsidiary-scoped reporting.
export const weeklyForecasts = pgTable(
  "weekly_forecasts",
  {
    id: serial("id").primaryKey(),
    weekStart: text("week_start").notNull(), // YYYY-MM-DD (Monday)
    entityId: integer("entity_id").notNull().default(0),
    categoryId: integer("category_id").references(() => categories.id).notNull(),
    amount: numeric("amount").notNull(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    weekCategoryEntityUnique: uniqueIndex("weekly_forecasts_week_category_entity_uniq").on(
      table.weekStart,
      table.categoryId,
      table.entityId,
    ),
  }),
);

// Expected billings by month (YYYY-MM) — feeds projected AR collections
export const expectedBillings = pgTable("expected_billings", {
  id: serial("id").primaryKey(),
  month: text("month").notNull(), // YYYY-MM
  // Owning entity (0 = default entity). NOT NULL so the per-entity unique
  // upsert works (Postgres treats NULLs as distinct in unique indexes).
  entityId: integer("entity_id").notNull().default(0),
  amount: numeric("amount").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  monthEntityUnique: uniqueIndex("expected_billings_month_entity_uniq").on(table.month, table.entityId),
}));

// Collection curve: what % of a month's billings is collected N months later
export const billingCollectionRates = pgTable("billing_collection_rates", {
  id: serial("id").primaryKey(),
  monthOffset: integer("month_offset").notNull().unique(), // 0 = billing month, 1 = next month...
  percent: numeric("percent").notNull(), // 0-100
});

// Monthly per-category forecast overrides imported from Excel.
// A month that has any rows here is driven entirely by these values (by category)
// instead of the invoice-based AP/AR projection. Amount is signed: positive =
// money in (inflow), negative = money out (outflow).
export const monthlyForecasts = pgTable(
  "monthly_forecasts",
  {
    id: serial("id").primaryKey(),
    // Despite the column name, this stores a WEEK start date "YYYY-MM-DD"
    // (the Sunday of the week) so the typed forecast lines up with the
    // weekly cash-flow view. Kept as `month` to avoid a column rename.
    month: text("month").notNull(), // YYYY-MM-DD (Sunday week start)
    // Owning entity (0 = default entity). NOT NULL so the unique upsert works.
    entityId: integer("entity_id").notNull().default(0),
    label: text("label").notNull(), // category / line name from Excel
    amount: numeric("amount").notNull(), // signed: + inflow, - outflow
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    monthLabelEntityUnique: uniqueIndex("monthly_forecasts_month_label_entity_uniq").on(table.month, table.label, table.entityId),
  }),
);

// Manual forecast items (Payroll, Credit Cards, anticipated bills not yet
// received, recurring inflows, etc.). `direction` is "inflow" or "outflow";
// `amount` is always stored as a positive magnitude and the direction decides
// the sign in the cash forecast. `category` is an optional grouping label that
// lines up with the AP / forecast category list. Table name kept for back-compat;
// pre-existing rows default to outflows.
export const manualOutflows = pgTable("manual_outflows", {
  id: serial("id").primaryKey(),
  // Owning entity (null = default entity). When transferToEntityId is set the
  // item is an INTERCOMPANY TRANSFER: an outflow for the owning entity and an
  // equal inflow for the receiving entity (nets to zero in the roll-up).
  entityId: integer("entity_id"),
  transferToEntityId: integer("transfer_to_entity_id"),
  name: text("name").notNull(),
  amount: numeric("amount").notNull(),
  direction: text("direction").notNull().default("outflow"), // inflow | outflow
  category: text("category"),
  frequency: text("frequency").notNull().default("once"),
  // Must-pay flag: outflows that absolutely have to be funded (e.g. payroll).
  mustPay: boolean("must_pay").notNull().default(false),
  startDate: timestamp("start_date").notNull(),
  endDate: timestamp("end_date"),
  createdAt: timestamp("created_at").defaultNow(),
});

// AP/AR Schemas
export const insertApAgingSchema = createInsertSchema(apAging).omit({ id: true, createdAt: true }).extend({
  amount: z.string().or(z.number()).transform(val => val.toString()),
  invoiceDate: z.string().or(z.date()).transform(val => new Date(val)),
  dueDate: z.string().or(z.date()).transform(val => new Date(val)),
  overridePayDate: z.string().or(z.date()).transform(val => new Date(val)).nullable().optional(),
});

export const insertApInstallmentSchema = createInsertSchema(apInstallments).omit({ id: true, createdAt: true }).extend({
  amount: z.string().or(z.number()).transform(val => val.toString()).refine(val => Number(val) > 0, "Installment amount must be greater than 0"),
  payDate: z.string().or(z.date()).transform(val => new Date(val)).refine(d => !isNaN(d.getTime()), "Invalid installment date"),
});

export const insertArAgingSchema = createInsertSchema(arAging).omit({ id: true, createdAt: true }).extend({
  amount: z.string().or(z.number()).transform(val => val.toString()),
  invoiceDate: z.string().or(z.date()).transform(val => new Date(val)),
  dueDate: z.string().or(z.date()).transform(val => new Date(val)),
});

export const insertBankBalanceSchema = createInsertSchema(bankBalance).omit({ id: true, updatedAt: true }).extend({
  amount: z.string().or(z.number()).transform(val => val.toString()),
  entityId: z.number().int().optional(),
});

export const insertCreditCardSchema = createInsertSchema(creditCards).omit({ id: true, updatedAt: true }).extend({
  name: z.string().min(1, "Card name is required"),
  creditLimit: z.string().or(z.number()).transform(val => val.toString()),
  currentBalance: z.string().or(z.number()).transform(val => val.toString()).optional(),
});
export type CreditCard = typeof creditCards.$inferSelect;
export type InsertCreditCard = z.infer<typeof insertCreditCardSchema>;

// Credit Card Payments: user-set scheduled paydowns for a card. Powers the
// per-card monthly limit timeline (when the balance comes down and available
// limit frees up). One row per scheduled payment.
export const creditCardPayments = pgTable("credit_card_payments", {
  id: serial("id").primaryKey(),
  creditCardId: integer("credit_card_id").notNull(),
  payDate: timestamp("pay_date").notNull(),
  amount: numeric("amount").notNull(),
  note: text("note"),
  mustPay: boolean("must_pay").notNull().default(false),
  paid: boolean("paid").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCreditCardPaymentSchema = createInsertSchema(creditCardPayments).omit({ id: true, createdAt: true }).extend({
  creditCardId: z.number().int(),
  payDate: z.string().or(z.date()).transform(val => new Date(val)).refine(d => !isNaN(d.getTime()), "Invalid payment date"),
  amount: z.string().or(z.number()).transform(val => val.toString()).refine(val => Number(val) > 0, "Payment amount must be greater than 0"),
  note: z.string().optional().nullable(),
  mustPay: z.boolean().optional().default(false),
});
export type CreditCardPayment = typeof creditCardPayments.$inferSelect;
export type InsertCreditCardPayment = z.infer<typeof insertCreditCardPaymentSchema>;

export const insertMonthlyCashBalanceSchema = createInsertSchema(monthlyCashBalances).omit({ id: true, updatedAt: true }).extend({
  month: z.string().regex(/^\d{4}-\d{2}$/, "Month must be in YYYY-MM format"),
  amount: z.string().or(z.number()).transform(val => val.toString()),
});

export const AP_PRIORITY_STATUSES = ["critical", "moderate", "services_suspended"] as const;
export type ApPriorityStatus = (typeof AP_PRIORITY_STATUSES)[number];

export const insertApVendorPrioritySchema = createInsertSchema(apVendorPriorities).omit({ id: true, updatedAt: true }).extend({
  vendorName: z.string().min(1, "Vendor name is required"),
  status: z.enum(AP_PRIORITY_STATUSES),
  note: z.string().nullable().optional(),
  invoiceNumbers: z.array(z.string()).nullable().optional(),
});
// invoiceNumbers is persisted as JSON text but always exposed as string[] | null
// by the storage layer, so override the inferred (string) type here.
export type ApVendorPriority = Omit<typeof apVendorPriorities.$inferSelect, "invoiceNumbers"> & {
  invoiceNumbers: string[] | null;
};
export type InsertApVendorPriority = z.infer<typeof insertApVendorPrioritySchema>;

export const insertArCustomerHistorySchema = createInsertSchema(arCustomerHistory).omit({ id: true, lastUpdated: true }).extend({
  avgDaysToPay: z.number().int().min(0),
  invoiceCount: z.number().int().min(0),
});

export const insertManualOutflowSchema = createInsertSchema(manualOutflows).omit({ id: true, createdAt: true }).extend({
  amount: z.string().or(z.number()).transform(val => val.toString()),
  direction: z.enum(["inflow", "outflow"]).default("outflow").optional(),
  category: z.string().nullable().optional(),
  entityId: z.number().int().nullable().optional(),
  transferToEntityId: z.number().int().nullable().optional(),
  startDate: z.string().or(z.date()).transform(val => new Date(val)),
  endDate: z.string().or(z.date()).transform(val => new Date(val)).nullable().optional(),
});

// AP/AR Types
export type ApAging = typeof apAging.$inferSelect;
export type InsertApAging = z.infer<typeof insertApAgingSchema>;
export type ApInstallment = typeof apInstallments.$inferSelect;
export type InsertApInstallment = z.infer<typeof insertApInstallmentSchema>;
export type ArAging = typeof arAging.$inferSelect;
export type InsertArAging = z.infer<typeof insertArAgingSchema>;
export const insertArUncollectableCustomerSchema = createInsertSchema(arUncollectableCustomers).omit({ id: true, createdAt: true });
export type ArUncollectableCustomer = typeof arUncollectableCustomers.$inferSelect;

export const insertApPaidBillSchema = createInsertSchema(apPaidBills).omit({ id: true, createdAt: true });
export type ApPaidBill = typeof apPaidBills.$inferSelect;
export type InsertApPaidBill = z.infer<typeof insertApPaidBillSchema>;
export type ApPartialPayment = typeof apPartialPayments.$inferSelect;
export const insertApMustPayBillSchema = createInsertSchema(apMustPayBills).omit({ id: true, createdAt: true });
export type ApMustPayBill = typeof apMustPayBills.$inferSelect;
export type InsertApMustPayBill = z.infer<typeof insertApMustPayBillSchema>;
export type MustPayLabel = typeof mustPayLabels.$inferSelect;
export type MustPayCategory = typeof mustPayCategories.$inferSelect;
export type InsertArUncollectableCustomer = z.infer<typeof insertArUncollectableCustomerSchema>;
export type BankBalance = typeof bankBalance.$inferSelect;
export type MustPaySettings = typeof mustPaySettings.$inferSelect;
export type MustPayWeekInflow = typeof mustPayWeekInflows.$inferSelect;
export type MmLocSettings = typeof mmLocSettings.$inferSelect;
export type MmLocDraw = typeof mmLocDraws.$inferSelect;
export type LoginEvent = typeof loginEvents.$inferSelect;
export type BillFirstSeen = typeof billFirstSeen.$inferSelect;
export type ApReviewSettings = typeof apReviewSettings.$inferSelect;
export type InsertBankBalance = z.infer<typeof insertBankBalanceSchema>;
export type VendorCategory = typeof vendorCategories.$inferSelect;
export type MonthlyCashBalance = typeof monthlyCashBalances.$inferSelect;
export type InsertMonthlyCashBalance = z.infer<typeof insertMonthlyCashBalanceSchema>;
export type ArCustomerHistory = typeof arCustomerHistory.$inferSelect;
export type InsertArCustomerHistory = z.infer<typeof insertArCustomerHistorySchema>;
export type ManualOutflow = typeof manualOutflows.$inferSelect;
export type InsertManualOutflow = z.infer<typeof insertManualOutflowSchema>;

export const insertWeeklyForecastSchema = createInsertSchema(weeklyForecasts).omit({ id: true, updatedAt: true }).extend({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "weekStart must be YYYY-MM-DD"),
  entityId: z.number().int().optional(),
  categoryId: z.number().int(),
  amount: z.string().or(z.number()).transform(val => val.toString()),
});
export type WeeklyForecast = typeof weeklyForecasts.$inferSelect;
export type InsertWeeklyForecast = z.infer<typeof insertWeeklyForecastSchema>;

export const insertMonthlyForecastSchema = createInsertSchema(monthlyForecasts).omit({ id: true, updatedAt: true }).extend({
  month: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Week must be in YYYY-MM-DD format"),
  label: z.string().min(1),
  amount: z.string().or(z.number()).transform(val => val.toString()),
  entityId: z.number().int().optional(),
});
export type MonthlyForecast = typeof monthlyForecasts.$inferSelect;
export type InsertMonthlyForecast = z.infer<typeof insertMonthlyForecastSchema>;

export const insertExpectedBillingSchema = createInsertSchema(expectedBillings).omit({ id: true, updatedAt: true }).extend({
  month: z.string().regex(/^\d{4}-\d{2}$/, "Month must be in YYYY-MM format"),
  amount: z.string().or(z.number()).transform(val => val.toString()),
  entityId: z.number().int().optional(),
});
export type ExpectedBilling = typeof expectedBillings.$inferSelect;
export type InsertExpectedBilling = z.infer<typeof insertExpectedBillingSchema>;

export const insertBillingCollectionRateSchema = createInsertSchema(billingCollectionRates).omit({ id: true }).extend({
  monthOffset: z.number().int().min(0).max(11),
  percent: z.string().or(z.number()).transform(val => val.toString()),
});
export type BillingCollectionRate = typeof billingCollectionRates.$inferSelect;
export type InsertBillingCollectionRate = z.infer<typeof insertBillingCollectionRateSchema>;

// Monthly per-category P&L entries (booked amounts) used to compare against actual cash transactions
export const pnlEntries = pgTable(
  "pnl_entries",
  {
    id: serial("id").primaryKey(),
    month: text("month").notNull(), // YYYY-MM
    categoryId: integer("category_id").references(() => categories.id).notNull(),
    amount: numeric("amount").notNull(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    monthCategoryUnique: uniqueIndex("pnl_entries_month_category_uniq").on(table.month, table.categoryId),
  }),
);

export const insertPnlEntrySchema = createInsertSchema(pnlEntries).omit({ id: true, updatedAt: true }).extend({
  month: z.string().regex(/^\d{4}-\d{2}$/, "month must be YYYY-MM"),
  categoryId: z.number().int(),
  amount: z.string().or(z.number()).transform(val => val.toString()),
});
export type PnlEntry = typeof pnlEntries.$inferSelect;
export type InsertPnlEntry = z.infer<typeof insertPnlEntrySchema>;

// Saved mapping from a P&L report row label (e.g. "Print Advertising Revenue")
// to an app category. categoryId null = explicitly ignored row. Labels are
// stored normalized (trimmed, lowercased, collapsed whitespace) so re-uploads
// of the same report reuse the mapping.
export const pnlRowMappings = pgTable(
  "pnl_row_mappings",
  {
    id: serial("id").primaryKey(),
    rowLabel: text("row_label").notNull(),
    categoryId: integer("category_id").references(() => categories.id),
  },
  (table) => ({
    rowLabelUnique: uniqueIndex("pnl_row_mappings_row_label_uniq").on(table.rowLabel),
  }),
);

export const insertPnlRowMappingSchema = createInsertSchema(pnlRowMappings).omit({ id: true }).extend({
  rowLabel: z.string().min(1),
  categoryId: z.number().int().nullable(),
});
export type PnlRowMapping = typeof pnlRowMappings.$inferSelect;
export type InsertPnlRowMapping = z.infer<typeof insertPnlRowMappingSchema>;
