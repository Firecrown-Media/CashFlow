import { db } from "./db";
import {
  transactions,
  categories,
  rules,
  subsidiaries,
  cashForecasts,
  cashForecastAdjustments,
  users,
  apAging,
  arAging,
  arUncollectableCustomers,
  apPaidBills,
  apPartialPayments,
  apMustPayBills,
  mustPayLabels,
  mustPayCategories,
  type ApMustPayBill,
  type MustPayLabel,
  type MustPayCategory,
  bankBalance,
  mustPaySettings,
  mmLocSettings,
  mmLocDraws,
  linesOfCredit,
  locEntries,
  migrationFlags,
  loginEvents,
  billFirstSeen,
  apReviewSettings,
  mustPayWeekInflows,
  monthlyCashBalances,
  arCustomerHistory,
  manualOutflows,
  weeklyForecasts,
  monthlyForecasts,
  pnlEntries,
  pnlRowMappings,
  entities,
  type Entity,
  arCustomerEntities,
  type ArCustomerEntity,
  arPubEntities,
  type ArPubEntity,
  type Transaction,
  type InsertTransaction,
  type Category,
  type InsertCategory,
  type Rule,
  type InsertRule,
  type Subsidiary,
  type InsertSubsidiary,
  type CashForecast,
  type InsertCashForecast,
  type CashForecastAdjustment,
  type InsertCashForecastAdjustment,
  type User,
  type ApAging,
  type InsertApAging,
  apInstallments,
  type ApInstallment,
  type InsertApInstallment,
  type ArAging,
  type InsertArAging,
  type ArUncollectableCustomer,
  type ApPaidBill,
  type ApPartialPayment,
  type BankBalance,
  type MustPaySettings,
  type MmLocSettings,
  type MmLocDraw,
  type LineOfCredit,
  type InsertLineOfCredit,
  type LocEntry,
  type InsertLocEntry,
  type LoginEvent,
  type BillFirstSeen,
  type ApReviewSettings,
  type MustPayWeekInflow,
  type InsertBankBalance,
  creditCards,
  type CreditCard,
  type InsertCreditCard,
  creditCardPayments,
  type CreditCardPayment,
  type InsertCreditCardPayment,
  vendorCategories,
  apVendorPriorities,
  allowedUsers,
  roles,
  APP_PAGE_KEYS,
  type AllowedUser,
  type InsertAllowedUser,
  type Role,
  type InsertRole,
  type VendorCategory,
  type ApVendorPriority,
  type ApPriorityStatus,
  type MonthlyCashBalance,
  type ArCustomerHistory,
  type InsertArCustomerHistory,
  type ManualOutflow,
  type InsertManualOutflow,
  type WeeklyForecast,
  type MonthlyForecast,
  type InsertMonthlyForecast,
  expectedBillings,
  type ExpectedBilling,
  billingCollectionRates,
  type BillingCollectionRate,
  type InsertBillingCollectionRate,
  type PnlEntry,
  type PnlRowMapping,
  apEntityOverrides,
  type ApEntityOverride,
} from "@shared/schema";
import { eq, and, isNull, inArray, sql, gte, lte, desc } from "drizzle-orm";
import bcrypt from "bcrypt";

export function normalizeVendorName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

// ap_vendor_priorities.invoice_numbers is a plain text column that holds a
// JSON-encoded list of invoice numbers. These helpers convert between the raw
// stored string and the string[] the rest of the app works with. The decoder
// also tolerates the legacy Postgres array-literal format (e.g. {"163724"}) so
// rows written before this change still read correctly.
function decodeInvoiceNumbers(raw: string | null): string[] | null {
  if (raw == null) return null;
  const s = raw.trim();
  if (!s) return null;
  let arr: string[];
  if (s.startsWith("[")) {
    try {
      const parsed = JSON.parse(s);
      arr = Array.isArray(parsed) ? parsed.map((x) => String(x)) : [s];
    } catch {
      arr = [s];
    }
  } else if (s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim();
    arr = inner
      ? inner.split(",").map((p) => p.trim().replace(/^"(.*)"$/, "$1"))
      : [];
  } else {
    arr = [s];
  }
  const cleaned = arr.map((x) => x.trim()).filter(Boolean);
  return cleaned.length ? cleaned : null;
}

function encodeInvoiceNumbers(list: string[] | null): string | null {
  if (!list) return null;
  const cleaned = Array.from(new Set(list.map((i) => i.trim()).filter(Boolean)));
  return cleaned.length ? JSON.stringify(cleaned) : null;
}

export interface IStorage {
  getTransactions(): Promise<Transaction[]>;
  createTransaction(transaction: InsertTransaction): Promise<Transaction>;
  updateTransactionCategory(id: number, categoryId: number): Promise<Transaction | undefined>;
  batchUpdateTransactionCategory(ids: number[], categoryId: number): Promise<number>;
  batchUpdateTransactionSubsidiary(ids: number[], subsidiaryId: number | null): Promise<number>;
  batchDeleteTransactions(ids: number[]): Promise<number>;
  
  getCategories(): Promise<Category[]>;
  createCategory(category: InsertCategory): Promise<Category>;
  mergeCategories(fromNames: string[], into: string): Promise<{ apUpdated: number; vendorUpdated: number; manualUpdated: number; monthlyForecastsUpdated: number; transactionsUpdated: number; rulesUpdated: number; categoriesRemoved: number; }>;
  getOrphanCategoryLabels(): Promise<string[]>;
  updateCategory(id: number, name: string): Promise<Category | undefined>;
  deleteCategory(id: number): Promise<boolean>;
  
  getRules(): Promise<Rule[]>;
  createRule(rule: InsertRule): Promise<Rule>;
  
  // Users
  getUsers(): Promise<User[]>;
  getUserById(id: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  createUser(email: string, password: string, role: "admin" | "limited", firstName?: string, lastName?: string): Promise<User>;
  updateUser(id: string, updates: { email?: string; firstName?: string; lastName?: string; role?: "admin" | "limited" }): Promise<User | undefined>;
  updateUserPassword(id: string, newPassword: string): Promise<boolean>;
  deleteUser(id: string): Promise<boolean>;
  verifyPassword(email: string, password: string): Promise<User | null>;
  upsertGoogleUser(profile: { googleId: string; email: string; firstName: string | null; lastName: string | null; picture: string | null }): Promise<User>;
  getAllowedUsers(): Promise<AllowedUser[]>;
  addAllowedUser(input: InsertAllowedUser): Promise<AllowedUser>;
  removeAllowedUser(id: number): Promise<boolean>;
  updateAllowedUserRole(id: number, role: string): Promise<AllowedUser | undefined>;
  isEmailAllowed(email: string): Promise<boolean>;
  getRoles(): Promise<Role[]>;
  getRoleByName(name: string): Promise<Role | undefined>;
  createRole(input: InsertRole): Promise<Role>;
  updateRole(id: number, updates: { name?: string; pages?: string[] }): Promise<Role | undefined>;
  deleteRole(id: number): Promise<boolean>;
  countRoleAssignments(name: string): Promise<number>;
  renameRoleAssignments(oldName: string, newName: string): Promise<void>;
  ensureSystemRoles(): Promise<void>;
  
  // Subsidiaries
  getSubsidiaries(): Promise<Subsidiary[]>;
  getSubsidiaryById(id: number): Promise<Subsidiary | undefined>;
  createSubsidiary(subsidiary: InsertSubsidiary): Promise<Subsidiary>;
  deleteSubsidiary(id: number): Promise<boolean>;
  updateTransactionSubsidiary(id: number, subsidiaryId: number | null): Promise<Transaction | undefined>;
  
  // Helper for auto-coding
  getUncategorizedTransactions(): Promise<Transaction[]>;
  
  // Cash Forecasts
  getCashForecasts(): Promise<CashForecast[]>;
  getCashForecastById(id: number): Promise<CashForecast | undefined>;
  createCashForecast(forecast: InsertCashForecast): Promise<CashForecast>;
  updateCashForecast(id: number, forecast: Partial<InsertCashForecast>): Promise<CashForecast | undefined>;
  deleteCashForecast(id: number): Promise<boolean>;
  
  // Cash Forecast Adjustments
  getCashForecastAdjustments(forecastId: number): Promise<CashForecastAdjustment[]>;
  createCashForecastAdjustment(adjustment: InsertCashForecastAdjustment): Promise<CashForecastAdjustment>;
  updateCashForecastAdjustment(id: number, adjustment: Partial<InsertCashForecastAdjustment>): Promise<CashForecastAdjustment | undefined>;
  deleteCashForecastAdjustment(id: number): Promise<boolean>;

  // Entities
  getEntities(): Promise<Entity[]>;
  createEntity(input: { name: string; rampEntityId?: string | null; isDefault?: boolean; active?: boolean; sortOrder?: number }): Promise<Entity>;
  updateEntity(id: number, updates: { name?: string; active?: boolean; sortOrder?: number }): Promise<Entity | undefined>;
  linkEntityToRamp(id: number, rampEntityId: string, name: string): Promise<Entity | undefined>;
  ensureDefaultEntity(): Promise<Entity>;

  // AR customer -> entity mapping
  getArCustomerEntities(): Promise<ArCustomerEntity[]>;
  upsertArCustomerEntity(customerName: string, entityId: number): Promise<ArCustomerEntity>;
  deleteArCustomerEntity(customerName: string): Promise<boolean>;
  getArPubEntities(): Promise<ArPubEntity[]>;
  upsertArPubEntity(pubName: string, entityId: number): Promise<ArPubEntity>;
  deleteArPubEntity(pubName: string): Promise<boolean>;

  // Bank Balance
  getBankBalance(): Promise<BankBalance | undefined>;
  getBankBalances(): Promise<BankBalance[]>;
  upsertBankBalance(amount: string, entityId?: number): Promise<BankBalance>;

  // Must-Pay Forecast settings
  getMustPaySettings(): Promise<MustPaySettings | undefined>;
  upsertMustPayWeeklyInflow(weeklyInflow: string): Promise<MustPaySettings>;
  getMmLocSettings(): Promise<MmLocSettings | undefined>;
  upsertMmLocCreditLimit(creditLimit: string): Promise<MmLocSettings>;
  getMmLocDraws(): Promise<MmLocDraw[]>;
  // Lines of credit (general, entity-scoped)
  getLinesOfCredit(): Promise<LineOfCredit[]>;
  createLineOfCredit(loc: InsertLineOfCredit): Promise<LineOfCredit>;
  updateLineOfCredit(id: number, fields: Partial<InsertLineOfCredit>): Promise<LineOfCredit | undefined>;
  deleteLineOfCredit(id: number): Promise<boolean>;
  getLocEntries(): Promise<LocEntry[]>;
  createLocEntry(entry: InsertLocEntry): Promise<LocEntry>;
  deleteLocEntry(id: number): Promise<boolean>;
  isMigrationComplete(key: string): Promise<boolean>;
  markMigrationComplete(key: string): Promise<void>;
  migrateMmLocTransactionally(migrationKey: string, name: string): Promise<"migrated" | "already-done" | "existing" | "empty">;
  // Legacy MM LOC writes, serialized against the migration by the same
  // advisory lock. Each returns null when the migration has completed (the
  // legacy tables are frozen history).
  upsertMmLocCreditLimitLocked(migrationKey: string, creditLimit: string): Promise<MmLocSettings | null>;
  addMmLocDrawLocked(migrationKey: string, draw: { date: string; amount: string; type: string; note?: string | null }): Promise<MmLocDraw | null>;
  deleteMmLocDrawLocked(migrationKey: string, id: number): Promise<boolean | null>;
  getBillFirstSeen(): Promise<BillFirstSeen[]>;
  recordBillsFirstSeen(billKeys: string[]): Promise<void>;
  getApReviewSettings(): Promise<ApReviewSettings | undefined>;
  markApBillsReviewed(): Promise<ApReviewSettings>;
  recordLoginEvent(event: { email: string; name?: string | null; ip?: string | null; userAgent?: string | null }): Promise<void>;
  getLoginEvents(limit?: number): Promise<LoginEvent[]>;
  addMmLocDraw(draw: { date: string; amount: string; type: string; note?: string | null }): Promise<MmLocDraw>;
  deleteMmLocDraw(id: number): Promise<void>;
  getMustPayWeekInflows(): Promise<MustPayWeekInflow[]>;
  upsertMustPayWeekInflow(weekStart: string, amount: string): Promise<MustPayWeekInflow>;
  deleteMustPayWeekInflow(weekStart: string): Promise<boolean>;

  // Credit Cards
  getCreditCards(): Promise<CreditCard[]>;
  createCreditCard(card: InsertCreditCard): Promise<CreditCard>;
  updateCreditCard(id: number, fields: Partial<InsertCreditCard>): Promise<CreditCard | undefined>;
  deleteCreditCard(id: number): Promise<boolean>;
  getCreditCardPayments(): Promise<CreditCardPayment[]>;
  createCreditCardPayment(payment: InsertCreditCardPayment): Promise<CreditCardPayment>;
  deleteCreditCardPayment(id: number): Promise<boolean>;
  setCreditCardPaymentPaid(id: number, paid: boolean): Promise<CreditCardPayment | undefined>;

  getMonthlyCashBalances(): Promise<MonthlyCashBalance[]>;
  upsertMonthlyCashBalance(month: string, amount: string): Promise<MonthlyCashBalance>;
  deleteMonthlyCashBalance(id: number): Promise<boolean>;

  getWeeklyForecasts(weekStart?: string, entityId?: number): Promise<WeeklyForecast[]>;
  upsertWeeklyForecast(weekStart: string, entityId: number, categoryId: number, amount: string): Promise<WeeklyForecast>;
  deleteWeeklyForecast(id: number): Promise<boolean>;
  getPnlEntries(month?: string): Promise<PnlEntry[]>;
  upsertPnlEntry(month: string, categoryId: number, amount: string): Promise<PnlEntry>;
  deletePnlEntry(id: number): Promise<boolean>;
  deletePnlEntriesForMonths(months: string[]): Promise<number>;
  getPnlRowMappings(): Promise<PnlRowMapping[]>;
  upsertPnlRowMapping(rowLabel: string, categoryId: number | null): Promise<PnlRowMapping>;

  // AP Aging
  getApAging(): Promise<ApAging[]>;
  createApAgingBatch(items: InsertApAging[]): Promise<ApAging[]>;
  updateApAgingOverrideDate(id: number, overridePayDate: Date | null): Promise<ApAging | undefined>;
  updateApAgingOverrideDateBatch(ids: number[], overridePayDate: Date | null): Promise<number>;
  pushApAgingOverrideDateBatch(ids: number[], days: number): Promise<number>;
  updateApAgingCategory(id: number, category: string | null): Promise<ApAging | undefined>;
  updateApAgingCategoryBatch(ids: number[], category: string | null): Promise<ApAging[]>;
  setApAgingCategoryByVendor(vendorName: string, category: string | null): Promise<number>;
  updateApAgingCreditCard(id: number, creditCardId: number | null): Promise<ApAging | undefined>;
  updateApAgingCreditCardBatch(ids: number[], creditCardId: number | null): Promise<ApAging[]>;
  updateApAgingEntity(id: number, entityId: number | null): Promise<ApAging | undefined>;
  // AP entity overrides — survive Ramp syncs; keyed by vendor + invoice number.
  getApEntityOverrides(): Promise<ApEntityOverride[]>;
  upsertApEntityOverride(vendorName: string, invoiceNumber: string, entityId: number): Promise<ApEntityOverride>;
  deleteApEntityOverride(vendorName: string, invoiceNumber: string): Promise<void>;
  clearApAging(): Promise<void>;
  getApInstallments(): Promise<ApInstallment[]>;
  replaceApInstallments(vendorName: string, invoiceNumber: string, items: InsertApInstallment[]): Promise<ApInstallment[]>;
  deleteApInstallmentsForInvoice(vendorName: string, invoiceNumber: string): Promise<void>;
  rekeyApInstallments(oldVendorName: string, oldInvoiceNumber: string, newVendorName: string, newInvoiceNumber: string): Promise<number>;

  // Vendor Categories (sticky vendor -> category memory)
  getVendorCategories(): Promise<VendorCategory[]>;
  upsertVendorCategory(vendorName: string, category: string): Promise<VendorCategory>;
  deleteVendorCategory(vendorName: string): Promise<boolean>;
  getApVendorPriorities(): Promise<ApVendorPriority[]>;
  upsertApVendorPriority(vendorName: string, status: ApPriorityStatus, note: string | null, invoiceNumbers: string[] | null): Promise<ApVendorPriority>;
  deleteApVendorPriority(vendorName: string): Promise<boolean>;
  removePaidVendorPriorities(previousAp: ApAging[], currentAp: ApAging[]): Promise<number>;

  // AR Aging
  getArAging(): Promise<ArAging[]>;
  createArAgingBatch(items: InsertArAging[]): Promise<ArAging[]>;
  clearArAging(): Promise<void>;
  clearArCustomerHistory(): Promise<void>;

  // AR Uncollectable Customers
  getArUncollectableCustomers(): Promise<ArUncollectableCustomer[]>;
  addArUncollectableCustomer(customerName: string, note: string | null): Promise<ArUncollectableCustomer>;
  removeArUncollectableCustomer(customerName: string): Promise<boolean>;

  // AP Paid Bills
  getApPaidBills(): Promise<ApPaidBill[]>;
  addApPaidBill(vendorName: string, invoiceNumber: string): Promise<ApPaidBill>;
  removeApPaidBill(vendorName: string, invoiceNumber: string): Promise<boolean>;
  getApPartialPayments(): Promise<ApPartialPayment[]>;
  applyApPartialPayment(vendorName: string, invoiceNumber: string, amount: number): Promise<ApPartialPayment>;
  removeApPartialPayment(vendorName: string, invoiceNumber: string): Promise<boolean>;

  // AP Must-Pay Bills
  getApMustPayBills(): Promise<ApMustPayBill[]>;
  addApMustPayBill(vendorName: string, invoiceNumber: string): Promise<ApMustPayBill>;
  removeApMustPayBill(vendorName: string, invoiceNumber: string): Promise<boolean>;

  // Must-Pay typed-forecast labels
  getMustPayLabels(): Promise<MustPayLabel[]>;
  addMustPayLabel(label: string): Promise<MustPayLabel>;
  removeMustPayLabel(label: string): Promise<boolean>;
  getMustPayCategories(): Promise<MustPayCategory[]>;
  addMustPayCategory(categoryName: string): Promise<MustPayCategory>;
  removeMustPayCategory(categoryName: string): Promise<boolean>;

  // AR Customer History
  getArCustomerHistory(): Promise<ArCustomerHistory[]>;
  upsertArCustomerHistory(customerName: string, avgDaysToPay: number, invoiceCount: number, companyId?: string | null): Promise<ArCustomerHistory>;

  // Manual Outflows
  getManualOutflows(): Promise<ManualOutflow[]>;
  createManualOutflow(outflow: InsertManualOutflow): Promise<ManualOutflow>;
  updateManualOutflow(id: number, outflow: Partial<InsertManualOutflow>): Promise<ManualOutflow | undefined>;
  deleteManualOutflow(id: number): Promise<void>;

  // Monthly Forecasts (Excel-imported long-term forecast)
  getMonthlyForecasts(): Promise<MonthlyForecast[]>;
  replaceMonthlyForecasts(forecasts: InsertMonthlyForecast[], entityId?: number): Promise<MonthlyForecast[]>;
  replaceMonthlyForecastScope(months: string[], labels: string[], forecasts: InsertMonthlyForecast[], entityId?: number): Promise<MonthlyForecast[]>;
  mergeMonthlyForecasts(forecasts: InsertMonthlyForecast[]): Promise<MonthlyForecast[]>;
  deleteAllMonthlyForecasts(entityId?: number): Promise<void>;
  deleteMonthlyForecastsByLabel(label: string, from?: string, to?: string, entityId?: number): Promise<number>;

  // Expected Billings + collection curve
  getExpectedBillings(): Promise<ExpectedBilling[]>;
  upsertExpectedBilling(month: string, amount: string, entityId?: number): Promise<ExpectedBilling>;
  deleteExpectedBilling(id: number): Promise<void>;
  getBillingCollectionRates(): Promise<BillingCollectionRate[]>;
  replaceBillingCollectionRates(rates: InsertBillingCollectionRate[]): Promise<BillingCollectionRate[]>;
}

export class DatabaseStorage implements IStorage {
  async getTransactions(): Promise<Transaction[]> {
    return await db.select().from(transactions).orderBy(transactions.date);
  }

  async createTransaction(insertTransaction: InsertTransaction): Promise<Transaction> {
    const amount = Number(insertTransaction.amount);
    const type = insertTransaction.type || (amount >= 0 ? "inflow" : "outflow");
    const status = insertTransaction.status || (insertTransaction.categoryId ? "categorized" : "uncategorized");
    const [transaction] = await db
      .insert(transactions)
      .values({ ...insertTransaction, type, status })
      .returning();
    return transaction;
  }

  async updateTransactionCategory(id: number, categoryId: number): Promise<Transaction | undefined> {
    const [updated] = await db
      .update(transactions)
      .set({ categoryId, status: "categorized" })
      .where(eq(transactions.id, id))
      .returning();
    return updated;
  }

  async batchUpdateTransactionCategory(ids: number[], categoryId: number): Promise<number> {
    const result = await db
      .update(transactions)
      .set({ categoryId, status: "categorized" })
      .where(inArray(transactions.id, ids));
    return ids.length;
  }

  async batchUpdateTransactionSubsidiary(ids: number[], subsidiaryId: number | null): Promise<number> {
    await db
      .update(transactions)
      .set({ subsidiaryId })
      .where(inArray(transactions.id, ids));
    return ids.length;
  }

  async batchDeleteTransactions(ids: number[]): Promise<number> {
    await db.delete(transactions).where(inArray(transactions.id, ids));
    return ids.length;
  }

  async getCategories(): Promise<Category[]> {
    return await db.select().from(categories);
  }

  async createCategory(insertCategory: InsertCategory): Promise<Category> {
    const [category] = await db.insert(categories).values(insertCategory).returning();
    return category;
  }

  async updateCategory(id: number, name: string): Promise<Category | undefined> {
    const [updated] = await db
      .update(categories)
      .set({ name })
      .where(eq(categories.id, id))
      .returning();
    return updated;
  }

  async deleteCategory(id: number): Promise<boolean> {
    const result = await db.delete(categories).where(eq(categories.id, id));
    return true;
  }

  async getRules(): Promise<Rule[]> {
    return await db.select().from(rules);
  }

  async createRule(insertRule: InsertRule): Promise<Rule> {
    const [rule] = await db.insert(rules).values(insertRule).returning();
    return rule;
  }

  async getUncategorizedTransactions(): Promise<Transaction[]> {
    return await db
      .select()
      .from(transactions)
      .where(isNull(transactions.categoryId));
  }

  async getSubsidiaries(): Promise<Subsidiary[]> {
    return await db.select().from(subsidiaries).orderBy(subsidiaries.name);
  }

  async getSubsidiaryById(id: number): Promise<Subsidiary | undefined> {
    const [subsidiary] = await db.select().from(subsidiaries).where(eq(subsidiaries.id, id));
    return subsidiary;
  }

  async createSubsidiary(insertSubsidiary: InsertSubsidiary): Promise<Subsidiary> {
    const [subsidiary] = await db.insert(subsidiaries).values(insertSubsidiary).returning();
    return subsidiary;
  }

  async deleteSubsidiary(id: number): Promise<boolean> {
    await db.update(transactions).set({ subsidiaryId: null }).where(eq(transactions.subsidiaryId, id));
    await db.delete(subsidiaries).where(eq(subsidiaries.id, id));
    return true;
  }

  async updateTransactionSubsidiary(id: number, subsidiaryId: number | null): Promise<Transaction | undefined> {
    const [updated] = await db
      .update(transactions)
      .set({ subsidiaryId })
      .where(eq(transactions.id, id))
      .returning();
    return updated;
  }

  // User methods
  async getUsers(): Promise<User[]> {
    return await db.select().from(users).orderBy(users.email);
  }

  async getUserById(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
    return user;
  }

  async createUser(email: string, password: string, role: "admin" | "limited", firstName?: string, lastName?: string): Promise<User> {
    const passwordHash = await bcrypt.hash(password, 12);
    const [user] = await db.insert(users).values({
      email: email.toLowerCase(),
      passwordHash,
      role,
      firstName: firstName || null,
      lastName: lastName || null,
    }).returning();
    return user;
  }

  async updateUser(id: string, updates: { email?: string; firstName?: string; lastName?: string; role?: "admin" | "limited" }): Promise<User | undefined> {
    const updateData: any = { updatedAt: new Date() };
    if (updates.email) updateData.email = updates.email.toLowerCase();
    if (updates.firstName !== undefined) updateData.firstName = updates.firstName;
    if (updates.lastName !== undefined) updateData.lastName = updates.lastName;
    if (updates.role) updateData.role = updates.role;
    
    const [updated] = await db.update(users).set(updateData).where(eq(users.id, id)).returning();
    return updated;
  }

  async updateUserPassword(id: string, newPassword: string): Promise<boolean> {
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await db.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, id));
    return true;
  }

  async deleteUser(id: string): Promise<boolean> {
    await db.delete(users).where(eq(users.id, id));
    return true;
  }

  async verifyPassword(email: string, password: string): Promise<User | null> {
    const user = await this.getUserByEmail(email);
    if (!user || !user.passwordHash) return null;
    
    const isValid = await bcrypt.compare(password, user.passwordHash);
    return isValid ? user : null;
  }

  async upsertGoogleUser(profile: { googleId: string; email: string; firstName: string | null; lastName: string | null; picture: string | null }): Promise<User> {
    const email = profile.email.toLowerCase();
    const existing = await this.getUserByEmail(email);
    const allowed = await db.select().from(allowedUsers).where(eq(allowedUsers.email, email));
    // Default to least-privilege ("limited") if the allow-list row is somehow missing.
    const role = allowed[0]?.role ?? "limited";

    if (existing) {
      const [updated] = await db.update(users).set({
        googleId: profile.googleId,
        firstName: profile.firstName ?? existing.firstName,
        lastName: profile.lastName ?? existing.lastName,
        picture: profile.picture ?? (existing as any).picture,
        role,
        updatedAt: new Date(),
      } as any).where(eq(users.id, existing.id)).returning();
      return updated;
    }

    const [created] = await db.insert(users).values({
      email,
      googleId: profile.googleId,
      firstName: profile.firstName,
      lastName: profile.lastName,
      picture: profile.picture,
      role,
    } as any).returning();
    return created;
  }

  async getAllowedUsers(): Promise<AllowedUser[]> {
    return await db.select().from(allowedUsers).orderBy(allowedUsers.email);
  }

  async addAllowedUser(input: InsertAllowedUser): Promise<AllowedUser> {
    const [created] = await db.insert(allowedUsers).values({
      email: input.email.toLowerCase(),
      role: input.role ?? "admin",
    }).returning();
    return created;
  }

  async removeAllowedUser(id: number): Promise<boolean> {
    await db.delete(allowedUsers).where(eq(allowedUsers.id, id));
    return true;
  }

  async updateAllowedUserRole(id: number, role: string): Promise<AllowedUser | undefined> {
    const [updated] = await db
      .update(allowedUsers)
      .set({ role })
      .where(eq(allowedUsers.id, id))
      .returning();
    // Propagate to the users table so the change takes effect without re-login.
    if (updated) {
      await db.update(users).set({ role, updatedAt: new Date() }).where(eq(users.email, updated.email));
    }
    return updated;
  }

  // Roles
  async getRoles(): Promise<Role[]> {
    return await db.select().from(roles).orderBy(roles.name);
  }

  async getRoleByName(name: string): Promise<Role | undefined> {
    const [role] = await db.select().from(roles).where(eq(roles.name, name));
    return role;
  }

  async createRole(input: InsertRole): Promise<Role> {
    const [created] = await db.insert(roles).values({
      name: input.name,
      pages: input.pages ?? [],
      isSystem: false,
    }).returning();
    return created;
  }

  async updateRole(id: number, updates: { name?: string; pages?: string[] }): Promise<Role | undefined> {
    const data: any = {};
    if (updates.name !== undefined) data.name = updates.name;
    if (updates.pages !== undefined) data.pages = updates.pages;
    if (Object.keys(data).length === 0) {
      const [existing] = await db.select().from(roles).where(eq(roles.id, id));
      return existing;
    }
    const [updated] = await db.update(roles).set(data).where(eq(roles.id, id)).returning();
    return updated;
  }

  async deleteRole(id: number): Promise<boolean> {
    await db.delete(roles).where(eq(roles.id, id));
    return true;
  }

  // How many people are currently assigned this role name (allow-list + users).
  async countRoleAssignments(name: string): Promise<number> {
    const allowed = await db.select().from(allowedUsers).where(eq(allowedUsers.role, name));
    const signedIn = await db.select().from(users).where(eq(users.role, name));
    const emails = new Set(allowed.map((a) => a.email.toLowerCase()));
    for (const u of signedIn) emails.add(u.email.toLowerCase());
    return emails.size;
  }

  // Repoint everyone on `oldName` to `newName` (used when a role is renamed).
  async renameRoleAssignments(oldName: string, newName: string): Promise<void> {
    await db.update(allowedUsers).set({ role: newName }).where(eq(allowedUsers.role, oldName));
    await db.update(users).set({ role: newName, updatedAt: new Date() }).where(eq(users.role, oldName));
  }

  // Ensure the built-in roles exist. "admin" = full access (super-role),
  // "limited" = everything except user/role management (preserves prior behavior).
  async ensureSystemRoles(): Promise<void> {
    const existing = await db.select().from(roles);
    const byName = new Map(existing.map((r) => [r.name, r]));
    if (!byName.has("admin")) {
      await db.insert(roles).values({ name: "admin", pages: APP_PAGE_KEYS, isSystem: true });
    }
    const limited = byName.get("limited");
    if (!limited) {
      const limitedPages = APP_PAGE_KEYS.filter((p) => p !== "users");
      await db.insert(roles).values({ name: "limited", pages: limitedPages, isSystem: true });
    } else {
      // Backfill: pages added to APP_PAGES after this role was seeded, since
      // the default for "limited" is every page except "users".
      const missing = APP_PAGE_KEYS.filter((p) => p !== "users" && !limited.pages.includes(p));
      if (missing.length > 0) {
        await db
          .update(roles)
          .set({ pages: [...limited.pages, ...missing] })
          .where(eq(roles.name, "limited"));
      }
    }
  }

  async isEmailAllowed(email: string): Promise<boolean> {
    const e = email.toLowerCase();
    const rows = await db.select().from(allowedUsers).where(eq(allowedUsers.email, e));
    return rows.length > 0;
  }

  // Cash Forecast methods
  async getCashForecasts(): Promise<CashForecast[]> {
    return await db.select().from(cashForecasts).orderBy(cashForecasts.name);
  }

  async getCashForecastById(id: number): Promise<CashForecast | undefined> {
    const [forecast] = await db.select().from(cashForecasts).where(eq(cashForecasts.id, id));
    return forecast;
  }

  async createCashForecast(forecast: InsertCashForecast): Promise<CashForecast> {
    const [created] = await db.insert(cashForecasts).values(forecast).returning();
    return created;
  }

  async updateCashForecast(id: number, forecast: Partial<InsertCashForecast>): Promise<CashForecast | undefined> {
    const [updated] = await db
      .update(cashForecasts)
      .set(forecast)
      .where(eq(cashForecasts.id, id))
      .returning();
    return updated;
  }

  async deleteCashForecast(id: number): Promise<boolean> {
    await db.delete(cashForecastAdjustments).where(eq(cashForecastAdjustments.forecastId, id));
    await db.delete(cashForecasts).where(eq(cashForecasts.id, id));
    return true;
  }

  // Cash Forecast Adjustment methods
  async getCashForecastAdjustments(forecastId: number): Promise<CashForecastAdjustment[]> {
    return await db.select().from(cashForecastAdjustments).where(eq(cashForecastAdjustments.forecastId, forecastId));
  }

  async createCashForecastAdjustment(adjustment: InsertCashForecastAdjustment): Promise<CashForecastAdjustment> {
    const [created] = await db.insert(cashForecastAdjustments).values(adjustment).returning();
    return created;
  }

  async updateCashForecastAdjustment(id: number, adjustment: Partial<InsertCashForecastAdjustment>): Promise<CashForecastAdjustment | undefined> {
    const [updated] = await db
      .update(cashForecastAdjustments)
      .set(adjustment)
      .where(eq(cashForecastAdjustments.id, id))
      .returning();
    return updated;
  }

  async deleteCashForecastAdjustment(id: number): Promise<boolean> {
    await db.delete(cashForecastAdjustments).where(eq(cashForecastAdjustments.id, id));
    return true;
  }

  // Entity methods
  async getEntities(): Promise<Entity[]> {
    return await db.select().from(entities).orderBy(entities.sortOrder, entities.name);
  }

  async createEntity(input: { name: string; rampEntityId?: string | null; isDefault?: boolean; active?: boolean; sortOrder?: number }): Promise<Entity> {
    const [created] = await db.insert(entities).values({
      name: input.name,
      rampEntityId: input.rampEntityId ?? null,
      isDefault: input.isDefault ?? false,
      active: input.active ?? true,
      sortOrder: input.sortOrder ?? 0,
    }).returning();
    return created;
  }

  async updateEntity(id: number, updates: { name?: string; active?: boolean; sortOrder?: number }): Promise<Entity | undefined> {
    const set: any = {};
    if (updates.name !== undefined) set.name = updates.name;
    if (updates.active !== undefined) set.active = updates.active;
    if (updates.sortOrder !== undefined) set.sortOrder = updates.sortOrder;
    if (Object.keys(set).length === 0) {
      const [row] = await db.select().from(entities).where(eq(entities.id, id));
      return row;
    }
    const [updated] = await db.update(entities).set(set).where(eq(entities.id, id)).returning();
    return updated;
  }

  async linkEntityToRamp(id: number, rampEntityId: string, name: string): Promise<Entity | undefined> {
    const [updated] = await db.update(entities).set({ rampEntityId, name }).where(eq(entities.id, id)).returning();
    return updated;
  }

  // The DEFAULT entity owns every pre-existing cash row (entity_id null/0).
  // If none is marked yet, prefer an existing "Firecrown" entity, otherwise
  // create "Firecrown Media Inc".
  async ensureDefaultEntity(): Promise<Entity> {
    const all = await this.getEntities();
    const existing = all.find((e) => e.isDefault);
    if (existing) return existing;
    const firecrown = all.find((e) => /firecrown/i.test(e.name));
    if (firecrown) {
      const [updated] = await db.update(entities).set({ isDefault: true }).where(eq(entities.id, firecrown.id)).returning();
      return updated;
    }
    return await this.createEntity({ name: "Firecrown Media Inc", isDefault: true });
  }

  // AR customer -> entity mapping
  async getArCustomerEntities(): Promise<ArCustomerEntity[]> {
    return await db.select().from(arCustomerEntities).orderBy(arCustomerEntities.customerName);
  }

  async upsertArCustomerEntity(customerName: string, entityId: number): Promise<ArCustomerEntity> {
    const [row] = await db
      .insert(arCustomerEntities)
      .values({ customerName, entityId })
      .onConflictDoUpdate({ target: arCustomerEntities.customerName, set: { entityId, updatedAt: new Date() } })
      .returning();
    return row;
  }

  async deleteArCustomerEntity(customerName: string): Promise<boolean> {
    const deleted = await db.delete(arCustomerEntities).where(eq(arCustomerEntities.customerName, customerName)).returning();
    return deleted.length > 0;
  }

  // AR publication -> entity mapping (takes precedence over customer mapping)
  async getArPubEntities(): Promise<ArPubEntity[]> {
    return await db.select().from(arPubEntities).orderBy(arPubEntities.pubName);
  }

  // Reads normalize the key (trim/collapse/lowercase), so writes must match on
  // the same identity or case/whitespace variants would create duplicate rows
  // and deletes would miss. We keep the display casing of the first-seen name.
  async upsertArPubEntity(pubName: string, entityId: number): Promise<ArPubEntity> {
    const key = normalizeVendorName(pubName);
    const existing = (await db.select().from(arPubEntities)).find(r => normalizeVendorName(r.pubName) === key);
    if (existing) {
      const [row] = await db
        .update(arPubEntities)
        .set({ entityId, updatedAt: new Date() })
        .where(eq(arPubEntities.id, existing.id))
        .returning();
      return row;
    }
    const [row] = await db.insert(arPubEntities).values({ pubName: pubName.trim(), entityId }).returning();
    return row;
  }

  async deleteArPubEntity(pubName: string): Promise<boolean> {
    const key = normalizeVendorName(pubName);
    const matches = (await db.select().from(arPubEntities)).filter(r => normalizeVendorName(r.pubName) === key);
    if (matches.length === 0) return false;
    await db.delete(arPubEntities).where(inArray(arPubEntities.id, matches.map(m => m.id)));
    return true;
  }

  // Bank Balance methods
  async getBankBalance(): Promise<BankBalance | undefined> {
    const [balance] = await db.select().from(bankBalance).limit(1);
    return balance;
  }

  async getBankBalances(): Promise<BankBalance[]> {
    return await db.select().from(bankBalance).orderBy(bankBalance.entityId);
  }

  async getMustPaySettings(): Promise<MustPaySettings | undefined> {
    const [row] = await db.select().from(mustPaySettings).limit(1);
    return row;
  }

  async upsertMustPayWeeklyInflow(weeklyInflow: string): Promise<MustPaySettings> {
    const existing = await this.getMustPaySettings();
    if (existing) {
      const [updated] = await db
        .update(mustPaySettings)
        .set({ weeklyInflow })
        .where(eq(mustPaySettings.id, existing.id))
        .returning();
      return updated;
    }
    const [created] = await db.insert(mustPaySettings).values({ weeklyInflow }).returning();
    return created;
  }

  async getMmLocSettings(): Promise<MmLocSettings | undefined> {
    const [row] = await db.select().from(mmLocSettings).limit(1);
    return row;
  }

  async upsertMmLocCreditLimit(creditLimit: string): Promise<MmLocSettings> {
    const existing = await this.getMmLocSettings();
    if (existing) {
      const [updated] = await db
        .update(mmLocSettings)
        .set({ creditLimit })
        .where(eq(mmLocSettings.id, existing.id))
        .returning();
      return updated;
    }
    const [created] = await db.insert(mmLocSettings).values({ creditLimit }).returning();
    return created;
  }

  async getMmLocDraws(): Promise<MmLocDraw[]> {
    return db.select().from(mmLocDraws);
  }

  async addMmLocDraw(draw: { date: string; amount: string; type: string; note?: string | null }): Promise<MmLocDraw> {
    const [created] = await db.insert(mmLocDraws).values(draw).returning();
    return created;
  }

  async deleteMmLocDraw(id: number): Promise<void> {
    await db.delete(mmLocDraws).where(eq(mmLocDraws.id, id));
  }

  // Lines of credit (general, entity-scoped)
  async getLinesOfCredit(): Promise<LineOfCredit[]> {
    return db.select().from(linesOfCredit);
  }

  async createLineOfCredit(loc: InsertLineOfCredit): Promise<LineOfCredit> {
    const [created] = await db.insert(linesOfCredit).values(loc).returning();
    return created;
  }

  async updateLineOfCredit(id: number, fields: Partial<InsertLineOfCredit>): Promise<LineOfCredit | undefined> {
    const [updated] = await db.update(linesOfCredit).set(fields).where(eq(linesOfCredit.id, id)).returning();
    return updated;
  }

  async deleteLineOfCredit(id: number): Promise<boolean> {
    // Remove ledger entries first, then the facility.
    await db.delete(locEntries).where(eq(locEntries.locId, id));
    const result = await db.delete(linesOfCredit).where(eq(linesOfCredit.id, id)).returning();
    return result.length > 0;
  }

  async getLocEntries(): Promise<LocEntry[]> {
    return db.select().from(locEntries);
  }

  async createLocEntry(entry: InsertLocEntry): Promise<LocEntry> {
    const [created] = await db.insert(locEntries).values(entry).returning();
    return created;
  }

  async deleteLocEntry(id: number): Promise<boolean> {
    const result = await db.delete(locEntries).where(eq(locEntries.id, id)).returning();
    return result.length > 0;
  }

  async isMigrationComplete(key: string): Promise<boolean> {
    const [row] = await db.select().from(migrationFlags).where(eq(migrationFlags.key, key)).limit(1);
    return !!row;
  }

  async markMigrationComplete(key: string): Promise<void> {
    await db.insert(migrationFlags).values({ key }).onConflictDoNothing();
  }

  // Migrates the legacy Motion Museum LOC (mm_loc_settings + mm_loc_draws)
  // into linesOfCredit/locEntries. The legacy snapshot, facility/entry
  // inserts, and completion flag all happen inside ONE transaction holding a
  // transaction-scoped advisory lock keyed by the migration key: concurrent
  // app instances serialize, the flag is re-checked under the lock, and no
  // legacy write between snapshot and marker can be lost.
  async migrateMmLocTransactionally(
    migrationKey: string,
    name: string,
  ): Promise<"migrated" | "already-done" | "existing" | "empty"> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${migrationKey}))`);
      const [flag] = await tx.select().from(migrationFlags).where(eq(migrationFlags.key, migrationKey)).limit(1);
      if (flag) return "already-done";
      const markDone = () => tx.insert(migrationFlags).values({ key: migrationKey });
      const existing = await tx.select().from(linesOfCredit).where(eq(linesOfCredit.name, name));
      if (existing.length > 0) {
        await markDone(); // migrated before markers existed
        return "existing";
      }
      const [settings] = await tx.select().from(mmLocSettings).limit(1);
      const draws = await tx.select().from(mmLocDraws);
      const limit = Number(settings?.creditLimit ?? 0);
      if ((limit <= 0 && draws.length === 0) || (!settings && draws.length === 0)) {
        await markDone();
        return "empty"; // nothing to migrate
      }
      // Motion Museum is an AP category, not an entity; scope to default entity.
      const [loc] = await tx
        .insert(linesOfCredit)
        .values({ name, creditLimit: String(limit), entityId: null })
        .returning();
      if (draws.length > 0) {
        await tx.insert(locEntries).values(
          draws.map(d => ({
            locId: loc.id,
            date: d.date,
            amount: String(d.amount),
            type: d.type === "repayment" ? "repayment" : "draw",
            note: d.note ?? null,
          })),
        );
      }
      await markDone();
      return "migrated";
    });
  }

  // Runs a legacy MM LOC write under the SAME advisory lock as the migration
  // and re-checks the completion flag inside the locked transaction. This
  // makes migration-vs-legacy-write interleavings safe: a write either lands
  // before the migration snapshots (and is therefore included), or observes
  // the completed flag and is rejected (returns null).
  private async withMmLocWriteLock<T>(
    migrationKey: string,
    fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>,
  ): Promise<T | null> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${migrationKey}))`);
      const [flag] = await tx.select().from(migrationFlags).where(eq(migrationFlags.key, migrationKey)).limit(1);
      if (flag) return null; // frozen: migration completed
      return fn(tx);
    });
  }

  async upsertMmLocCreditLimitLocked(migrationKey: string, creditLimit: string): Promise<MmLocSettings | null> {
    return this.withMmLocWriteLock(migrationKey, async (tx) => {
      const [existing] = await tx.select().from(mmLocSettings).limit(1);
      if (existing) {
        const [updated] = await tx
          .update(mmLocSettings)
          .set({ creditLimit })
          .where(eq(mmLocSettings.id, existing.id))
          .returning();
        return updated;
      }
      const [created] = await tx.insert(mmLocSettings).values({ creditLimit }).returning();
      return created;
    });
  }

  async addMmLocDrawLocked(
    migrationKey: string,
    draw: { date: string; amount: string; type: string; note?: string | null },
  ): Promise<MmLocDraw | null> {
    return this.withMmLocWriteLock(migrationKey, async (tx) => {
      const [created] = await tx.insert(mmLocDraws).values(draw).returning();
      return created;
    });
  }

  async deleteMmLocDrawLocked(migrationKey: string, id: number): Promise<boolean | null> {
    return this.withMmLocWriteLock(migrationKey, async (tx) => {
      await tx.delete(mmLocDraws).where(eq(mmLocDraws.id, id));
      return true;
    });
  }

  async getBillFirstSeen(): Promise<BillFirstSeen[]> {
    return db.select().from(billFirstSeen);
  }
  async recordBillsFirstSeen(billKeys: string[]): Promise<void> {
    const unique = Array.from(new Set(billKeys.filter(k => k && k.trim())));
    if (unique.length === 0) return;
    await db
      .insert(billFirstSeen)
      .values(unique.map(billKey => ({ billKey })))
      .onConflictDoNothing({ target: billFirstSeen.billKey });
  }
  async getApReviewSettings(): Promise<ApReviewSettings | undefined> {
    const [row] = await db.select().from(apReviewSettings).limit(1);
    return row;
  }
  async markApBillsReviewed(): Promise<ApReviewSettings> {
    const existing = await this.getApReviewSettings();
    if (existing) {
      const [row] = await db
        .update(apReviewSettings)
        .set({ lastReviewedAt: new Date() })
        .where(eq(apReviewSettings.id, existing.id))
        .returning();
      return row;
    }
    const [row] = await db.insert(apReviewSettings).values({ lastReviewedAt: new Date() }).returning();
    return row;
  }
  async recordLoginEvent(event: { email: string; name?: string | null; ip?: string | null; userAgent?: string | null }): Promise<void> {
    await db.insert(loginEvents).values({
      email: event.email,
      name: event.name ?? null,
      ip: event.ip ?? null,
      userAgent: event.userAgent ?? null,
    });
  }

  async getLoginEvents(limit = 200): Promise<LoginEvent[]> {
    return db.select().from(loginEvents).orderBy(desc(loginEvents.loggedInAt)).limit(limit);
  }

  async getMustPayWeekInflows(): Promise<MustPayWeekInflow[]> {
    return db.select().from(mustPayWeekInflows);
  }

  async upsertMustPayWeekInflow(weekStart: string, amount: string): Promise<MustPayWeekInflow> {
    const [row] = await db
      .insert(mustPayWeekInflows)
      .values({ weekStart, amount })
      .onConflictDoUpdate({ target: mustPayWeekInflows.weekStart, set: { amount } })
      .returning();
    return row;
  }

  async deleteMustPayWeekInflow(weekStart: string): Promise<boolean> {
    const result = await db.delete(mustPayWeekInflows).where(eq(mustPayWeekInflows.weekStart, weekStart)).returning();
    return result.length > 0;
  }

  async upsertBankBalance(amount: string, entityId = 0): Promise<BankBalance> {
    const [row] = await db
      .insert(bankBalance)
      .values({ amount, entityId })
      .onConflictDoUpdate({ target: bankBalance.entityId, set: { amount, updatedAt: new Date() } })
      .returning();
    return row;
  }

  // Credit Card methods
  async getCreditCards(): Promise<CreditCard[]> {
    return await db.select().from(creditCards).orderBy(creditCards.id);
  }

  async createCreditCard(card: InsertCreditCard): Promise<CreditCard> {
    const [created] = await db
      .insert(creditCards)
      .values(card)
      .returning();
    return created;
  }

  async updateCreditCard(id: number, fields: Partial<InsertCreditCard>): Promise<CreditCard | undefined> {
    const [updated] = await db
      .update(creditCards)
      .set({ ...fields, updatedAt: new Date() })
      .where(eq(creditCards.id, id))
      .returning();
    return updated;
  }

  async deleteCreditCard(id: number): Promise<boolean> {
    // Un-charge any bills assigned to this card so they return to the cash
    // forecast instead of pointing at a deleted card.
    await db.update(apAging).set({ creditCardId: null }).where(eq(apAging.creditCardId, id));
    // Remove the card's scheduled payments too so no orphans linger.
    await db.delete(creditCardPayments).where(eq(creditCardPayments.creditCardId, id));
    const result = await db.delete(creditCards).where(eq(creditCards.id, id)).returning();
    return result.length > 0;
  }

  async getCreditCardPayments(): Promise<CreditCardPayment[]> {
    return await db.select().from(creditCardPayments).orderBy(creditCardPayments.payDate);
  }

  async createCreditCardPayment(payment: InsertCreditCardPayment): Promise<CreditCardPayment> {
    const [created] = await db
      .insert(creditCardPayments)
      .values(payment)
      .returning();
    return created;
  }

  async deleteCreditCardPayment(id: number): Promise<boolean> {
    const result = await db.delete(creditCardPayments).where(eq(creditCardPayments.id, id)).returning();
    return result.length > 0;
  }

  async setCreditCardPaymentPaid(id: number, paid: boolean): Promise<CreditCardPayment | undefined> {
    const [updated] = await db
      .update(creditCardPayments)
      .set({ paid })
      .where(eq(creditCardPayments.id, id))
      .returning();
    return updated;
  }

  // Monthly Cash Balance methods
  async getMonthlyCashBalances(): Promise<MonthlyCashBalance[]> {
    return await db.select().from(monthlyCashBalances).orderBy(monthlyCashBalances.month);
  }

  async upsertMonthlyCashBalance(month: string, amount: string): Promise<MonthlyCashBalance> {
    const [existing] = await db.select().from(monthlyCashBalances).where(eq(monthlyCashBalances.month, month)).limit(1);
    if (existing) {
      const [updated] = await db
        .update(monthlyCashBalances)
        .set({ amount, updatedAt: new Date() })
        .where(eq(monthlyCashBalances.id, existing.id))
        .returning();
      return updated;
    }
    const [created] = await db
      .insert(monthlyCashBalances)
      .values({ month, amount })
      .returning();
    return created;
  }

  async deleteMonthlyCashBalance(id: number): Promise<boolean> {
    const result = await db.delete(monthlyCashBalances).where(eq(monthlyCashBalances.id, id));
    return (result.rowCount ?? 0) > 0;
  }

  async getWeeklyForecasts(weekStart?: string, entityId?: number): Promise<WeeklyForecast[]> {
    const conditions = [];
    if (weekStart) conditions.push(eq(weeklyForecasts.weekStart, weekStart));
    if (entityId !== undefined) conditions.push(eq(weeklyForecasts.entityId, entityId));
    return await db
      .select()
      .from(weeklyForecasts)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(weeklyForecasts.weekStart);
  }

  async upsertWeeklyForecast(weekStart: string, entityId: number, categoryId: number, amount: string): Promise<WeeklyForecast> {
    const [saved] = await db
      .insert(weeklyForecasts)
      .values({ weekStart, entityId, categoryId, amount })
      .onConflictDoUpdate({
        target: [weeklyForecasts.weekStart, weeklyForecasts.categoryId, weeklyForecasts.entityId],
        set: { amount, updatedAt: new Date() },
      })
      .returning();
    return saved;
  }

  async deleteWeeklyForecast(id: number): Promise<boolean> {
    const result = await db.delete(weeklyForecasts).where(eq(weeklyForecasts.id, id));
    return (result.rowCount ?? 0) > 0;
  }

  async getPnlEntries(month?: string): Promise<PnlEntry[]> {
    if (month) {
      return await db.select().from(pnlEntries).where(eq(pnlEntries.month, month));
    }
    return await db.select().from(pnlEntries).orderBy(pnlEntries.month);
  }

  async upsertPnlEntry(month: string, categoryId: number, amount: string): Promise<PnlEntry> {
    const [saved] = await db
      .insert(pnlEntries)
      .values({ month, categoryId, amount })
      .onConflictDoUpdate({
        target: [pnlEntries.month, pnlEntries.categoryId],
        set: { amount, updatedAt: new Date() },
      })
      .returning();
    return saved;
  }

  async deletePnlEntry(id: number): Promise<boolean> {
    const result = await db.delete(pnlEntries).where(eq(pnlEntries.id, id));
    return (result.rowCount ?? 0) > 0;
  }

  async deletePnlEntriesForMonths(months: string[]): Promise<number> {
    if (months.length === 0) return 0;
    const result = await db.delete(pnlEntries).where(inArray(pnlEntries.month, months));
    return result.rowCount ?? 0;
  }

  async getPnlRowMappings(): Promise<PnlRowMapping[]> {
    return await db.select().from(pnlRowMappings).orderBy(pnlRowMappings.rowLabel);
  }

  async upsertPnlRowMapping(rowLabel: string, categoryId: number | null): Promise<PnlRowMapping> {
    const [saved] = await db
      .insert(pnlRowMappings)
      .values({ rowLabel, categoryId })
      .onConflictDoUpdate({
        target: [pnlRowMappings.rowLabel],
        set: { categoryId },
      })
      .returning();
    return saved;
  }

  // AP Aging methods
  async getApAging(): Promise<ApAging[]> {
    return await db.select().from(apAging).orderBy(apAging.dueDate);
  }

  async createApAgingBatch(items: InsertApAging[]): Promise<ApAging[]> {
    if (items.length === 0) return [];
    const created = await db.insert(apAging).values(items).returning();
    return created;
  }

  async updateApAgingOverrideDate(id: number, overridePayDate: Date | null): Promise<ApAging | undefined> {
    const [updated] = await db
      .update(apAging)
      .set({ overridePayDate })
      .where(eq(apAging.id, id))
      .returning();
    return updated;
  }

  async updateApAgingOverrideDateBatch(ids: number[], overridePayDate: Date | null): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await db
      .update(apAging)
      .set({ overridePayDate })
      .where(inArray(apAging.id, ids));
    return ids.length;
  }

  async pushApAgingOverrideDateBatch(ids: number[], days: number): Promise<number> {
    if (ids.length === 0) return 0;
    // Set each bill's scheduled pay date to `days` out from today's date,
    // regardless of the bill's current due date or existing override.
    await db
      .update(apAging)
      .set({
        overridePayDate: sql`CURRENT_DATE + (${days} * interval '1 day')`,
      })
      .where(inArray(apAging.id, ids));
    return ids.length;
  }

  async updateApAgingCategory(id: number, category: string | null): Promise<ApAging | undefined> {
    const [updated] = await db
      .update(apAging)
      .set({ category })
      .where(eq(apAging.id, id))
      .returning();
    return updated;
  }

  async updateApAgingCategoryBatch(ids: number[], category: string | null): Promise<ApAging[]> {
    if (ids.length === 0) return [];
    const result = await db
      .update(apAging)
      .set({ category })
      .where(inArray(apAging.id, ids))
      .returning();
    return result;
  }

  async setApAgingCategoryByVendor(vendorName: string, category: string | null): Promise<number> {
    // Match case/whitespace-insensitively so "ACME Inc" and "acme inc"
    // are treated as the same vendor.
    const target = normalizeVendorName(vendorName);
    const result = await db
      .update(apAging)
      .set({ category })
      .where(sql`lower(regexp_replace(trim(${apAging.vendorName}), '\\s+', ' ', 'g')) = ${target}`)
      .returning({ id: apAging.id });
    return result.length;
  }

  async updateApAgingCreditCard(id: number, creditCardId: number | null): Promise<ApAging | undefined> {
    const [updated] = await db
      .update(apAging)
      .set({ creditCardId })
      .where(eq(apAging.id, id))
      .returning();
    return updated;
  }

  async updateApAgingCreditCardBatch(ids: number[], creditCardId: number | null): Promise<ApAging[]> {
    if (ids.length === 0) return [];
    const result = await db
      .update(apAging)
      .set({ creditCardId })
      .where(inArray(apAging.id, ids))
      .returning();
    return result;
  }

  async updateApAgingEntity(id: number, entityId: number | null): Promise<ApAging | undefined> {
    const [updated] = await db
      .update(apAging)
      .set({ entityId })
      .where(eq(apAging.id, id))
      .returning();
    return updated;
  }

  async getApEntityOverrides(): Promise<ApEntityOverride[]> {
    return await db.select().from(apEntityOverrides);
  }

  async upsertApEntityOverride(vendorName: string, invoiceNumber: string, entityId: number): Promise<ApEntityOverride> {
    const [row] = await db
      .insert(apEntityOverrides)
      .values({ vendorName, invoiceNumber, entityId })
      .onConflictDoUpdate({
        target: [apEntityOverrides.vendorName, apEntityOverrides.invoiceNumber],
        set: { entityId },
      })
      .returning();
    return row;
  }

  async deleteApEntityOverride(vendorName: string, invoiceNumber: string): Promise<void> {
    await db
      .delete(apEntityOverrides)
      .where(
        and(
          eq(apEntityOverrides.vendorName, vendorName),
          eq(apEntityOverrides.invoiceNumber, invoiceNumber),
        ),
      );
  }

  async clearApAging(): Promise<void> {
    await db.delete(apAging);
  }

  // AP Installments (payment plans). Matched case/whitespace-insensitively on
  // vendor name (+ trimmed invoice number) so they survive CSV re-imports.
  async getApInstallments(): Promise<ApInstallment[]> {
    return await db.select().from(apInstallments).orderBy(apInstallments.payDate);
  }

  async replaceApInstallments(vendorName: string, invoiceNumber: string, items: InsertApInstallment[]): Promise<ApInstallment[]> {
    const vendorKey = normalizeVendorName(vendorName);
    const invoiceKey = invoiceNumber.trim();
    return await db.transaction(async (tx) => {
      await tx
        .delete(apInstallments)
        .where(sql`lower(regexp_replace(trim(${apInstallments.vendorName}), '\\s+', ' ', 'g')) = ${vendorKey} and trim(${apInstallments.invoiceNumber}) = ${invoiceKey}`);
      if (items.length === 0) return [];
      const created = await tx.insert(apInstallments).values(items).returning();
      return created;
    });
  }

  async deleteApInstallmentsForInvoice(vendorName: string, invoiceNumber: string): Promise<void> {
    const vendorKey = normalizeVendorName(vendorName);
    const invoiceKey = invoiceNumber.trim();
    await db
      .delete(apInstallments)
      .where(sql`lower(regexp_replace(trim(${apInstallments.vendorName}), '\\s+', ' ', 'g')) = ${vendorKey} and trim(${apInstallments.invoiceNumber}) = ${invoiceKey}`);
  }

  // Re-point an existing payment plan onto a new vendor/invoice key. Used when
  // a re-import (e.g. Ramp sync) brings the same bill back under a changed
  // invoice number, which would otherwise orphan the plan.
  async rekeyApInstallments(oldVendorName: string, oldInvoiceNumber: string, newVendorName: string, newInvoiceNumber: string): Promise<number> {
    const vendorKey = normalizeVendorName(oldVendorName);
    const invoiceKey = oldInvoiceNumber.trim();
    const updated = await db
      .update(apInstallments)
      .set({ vendorName: newVendorName, invoiceNumber: newInvoiceNumber })
      .where(sql`lower(regexp_replace(trim(${apInstallments.vendorName}), '\\s+', ' ', 'g')) = ${vendorKey} and trim(${apInstallments.invoiceNumber}) = ${invoiceKey}`)
      .returning({ id: apInstallments.id });
    return updated.length;
  }

  // Vendor Categories
  async getVendorCategories(): Promise<VendorCategory[]> {
    return await db.select().from(vendorCategories);
  }

  async upsertVendorCategory(vendorName: string, category: string): Promise<VendorCategory> {
    // Store the normalized vendor name as the unique key so lookups are
    // case/whitespace-insensitive. Atomic via ON CONFLICT to avoid races.
    const key = normalizeVendorName(vendorName);
    const [saved] = await db
      .insert(vendorCategories)
      .values({ vendorName: key, category })
      .onConflictDoUpdate({
        target: vendorCategories.vendorName,
        set: { category, updatedAt: new Date() },
      })
      .returning();
    return saved;
  }

  async deleteVendorCategory(vendorName: string): Promise<boolean> {
    const key = normalizeVendorName(vendorName);
    const result = await db
      .delete(vendorCategories)
      .where(eq(vendorCategories.vendorName, key))
      .returning({ id: vendorCategories.id });
    return result.length > 0;
  }

  async getApVendorPriorities(): Promise<ApVendorPriority[]> {
    const rows = await db.select().from(apVendorPriorities);
    return rows.map((r) => ({ ...r, invoiceNumbers: decodeInvoiceNumbers(r.invoiceNumbers) }));
  }

  async upsertApVendorPriority(vendorName: string, status: ApPriorityStatus, note: string | null, invoiceNumbers: string[] | null): Promise<ApVendorPriority> {
    // Match an existing flag case/whitespace-insensitively (same vendor identity
    // strategy used for AP categories/installments) so re-imports with different
    // casing don't create duplicate flags. The latest display casing is kept.
    const display = vendorName.trim();
    const norm = normalizeVendorName(display);
    // Normalize the invoice list: trim, drop blanks/dupes; empty => null (whole
    // vendor balance) so the rest of the app can treat null as "no scope".
    const invoices = invoiceNumbers
      ? Array.from(new Set(invoiceNumbers.map((i) => i.trim()).filter(Boolean)))
      : [];
    const invoiceList = invoices.length ? invoices : null;
    const encoded = encodeInvoiceNumbers(invoiceList);
    const existing = await db.select().from(apVendorPriorities);
    const match = existing.find((r) => normalizeVendorName(r.vendorName) === norm);
    if (match) {
      const [updated] = await db
        .update(apVendorPriorities)
        .set({ vendorName: display, status, note: note ?? null, invoiceNumbers: encoded, updatedAt: new Date() })
        .where(eq(apVendorPriorities.id, match.id))
        .returning();
      return { ...updated, invoiceNumbers: decodeInvoiceNumbers(updated.invoiceNumbers) };
    }
    const [inserted] = await db
      .insert(apVendorPriorities)
      .values({ vendorName: display, status, note: note ?? null, invoiceNumbers: encoded })
      .onConflictDoUpdate({
        target: apVendorPriorities.vendorName,
        set: { status, note: note ?? null, invoiceNumbers: encoded, updatedAt: new Date() },
      })
      .returning();
    return { ...inserted, invoiceNumbers: decodeInvoiceNumbers(inserted.invoiceNumbers) };
  }

  async deleteApVendorPriority(vendorName: string): Promise<boolean> {
    const norm = normalizeVendorName(vendorName);
    const existing = await db.select().from(apVendorPriorities);
    const match = existing.find((r) => normalizeVendorName(r.vendorName) === norm);
    if (!match) return false;
    const result = await db
      .delete(apVendorPriorities)
      .where(eq(apVendorPriorities.id, match.id))
      .returning({ id: apVendorPriorities.id });
    return result.length > 0;
  }

  // Remove vendor flags whose underlying AP was paid off (e.g. after a Ramp
  // sync removes paid bills from the open-bills list). A flag is only dropped
  // when its target was present BEFORE the refresh but is gone AFTER it, so
  // custom/non-AP flags (never in AP to begin with) are never touched.
  async removePaidVendorPriorities(previousAp: ApAging[], currentAp: ApAging[]): Promise<number> {
    const invKey = (vendor: string, invoice: string) =>
      `${normalizeVendorName(vendor)}||${invoice.trim().toLowerCase()}`;

    const prevInvoices = new Set<string>();
    const prevVendors = new Set<string>();
    for (const ap of previousAp) {
      prevVendors.add(normalizeVendorName(ap.vendorName));
      if (ap.invoiceNumber) prevInvoices.add(invKey(ap.vendorName, ap.invoiceNumber));
    }
    const currInvoices = new Set<string>();
    const currVendors = new Set<string>();
    for (const ap of currentAp) {
      currVendors.add(normalizeVendorName(ap.vendorName));
      if (ap.invoiceNumber) currInvoices.add(invKey(ap.vendorName, ap.invoiceNumber));
    }

    const priorities = await db.select().from(apVendorPriorities);
    const idsToRemove: number[] = [];
    // Invoice-scoped flags can list several invoices. When some (but not all) of
    // them are paid off, keep the flag but trim it down to the unpaid invoices.
    const toTrim: { id: number; invoiceNumbers: string[] }[] = [];
    for (const p of priorities) {
      const vendorNorm = normalizeVendorName(p.vendorName);
      const scoped = decodeInvoiceNumbers(p.invoiceNumbers) ?? [];
      if (scoped.length > 0) {
        // An invoice counts as paid only when it was present BEFORE the refresh
        // and is gone AFTER it (so invoices never in AP are left untouched).
        const remaining = scoped.filter((inv) => {
          const key = invKey(p.vendorName, inv);
          return !(prevInvoices.has(key) && !currInvoices.has(key));
        });
        if (remaining.length === 0) {
          idsToRemove.push(p.id);
        } else if (remaining.length < scoped.length) {
          toTrim.push({ id: p.id, invoiceNumbers: remaining });
        }
      } else {
        // Vendor-level flag: drop it once all of the vendor's bills are gone.
        if (prevVendors.has(vendorNorm) && !currVendors.has(vendorNorm)) idsToRemove.push(p.id);
      }
    }

    for (const t of toTrim) {
      await db
        .update(apVendorPriorities)
        .set({ invoiceNumbers: encodeInvoiceNumbers(t.invoiceNumbers), updatedAt: new Date() })
        .where(eq(apVendorPriorities.id, t.id));
    }

    if (idsToRemove.length === 0) return 0;
    const result = await db
      .delete(apVendorPriorities)
      .where(inArray(apVendorPriorities.id, idsToRemove))
      .returning({ id: apVendorPriorities.id });
    return result.length;
  }

  // AR Aging methods
  async getArAging(): Promise<ArAging[]> {
    return await db.select().from(arAging).orderBy(arAging.dueDate);
  }

  async createArAgingBatch(items: InsertArAging[]): Promise<ArAging[]> {
    if (items.length === 0) return [];
    const created = await db.insert(arAging).values(items).returning();
    return created;
  }

  async clearArAging(): Promise<void> {
    await db.delete(arAging);
  }

  async clearArCustomerHistory(): Promise<void> {
    await db.delete(arCustomerHistory);
  }

  // AR Uncollectable Customers methods
  async getArUncollectableCustomers(): Promise<ArUncollectableCustomer[]> {
    return await db.select().from(arUncollectableCustomers).orderBy(arUncollectableCustomers.customerName);
  }

  async addArUncollectableCustomer(customerName: string, note: string | null): Promise<ArUncollectableCustomer> {
    // Match an existing flag case/whitespace-insensitively (same identity strategy
    // as AP vendors) so re-imports with different casing don't create duplicates.
    const display = customerName.trim();
    const norm = normalizeVendorName(display);
    const existing = await db.select().from(arUncollectableCustomers);
    const match = existing.find((r) => normalizeVendorName(r.customerName) === norm);
    if (match) {
      const [updated] = await db
        .update(arUncollectableCustomers)
        .set({ customerName: display, note: note ?? null })
        .where(eq(arUncollectableCustomers.id, match.id))
        .returning();
      return updated;
    }
    const [inserted] = await db
      .insert(arUncollectableCustomers)
      .values({ customerName: display, note: note ?? null })
      .returning();
    return inserted;
  }

  async removeArUncollectableCustomer(customerName: string): Promise<boolean> {
    const norm = normalizeVendorName(customerName);
    const existing = await db.select().from(arUncollectableCustomers);
    const match = existing.find((r) => normalizeVendorName(r.customerName) === norm);
    if (!match) return false;
    await db.delete(arUncollectableCustomers).where(eq(arUncollectableCustomers.id, match.id));
    return true;
  }

  // AP Paid Bills methods. A bill's paid mark is keyed by vendor + invoice
  // number, matched case/whitespace-insensitively (same identity strategy as
  // installments) so it survives Ramp syncs / CSV re-imports.
  async getApPaidBills(): Promise<ApPaidBill[]> {
    return await db.select().from(apPaidBills).orderBy(apPaidBills.vendorName);
  }

  async addApPaidBill(vendorName: string, invoiceNumber: string): Promise<ApPaidBill> {
    const vendor = vendorName.trim();
    const invoice = invoiceNumber.trim();
    const vnorm = normalizeVendorName(vendor);
    const existing = await db.select().from(apPaidBills);
    const match = existing.find((r) => normalizeVendorName(r.vendorName) === vnorm && r.invoiceNumber.trim() === invoice);
    if (match) return match;
    const [inserted] = await db.insert(apPaidBills).values({ vendorName: vendor, invoiceNumber: invoice }).returning();
    return inserted;
  }

  async removeApPaidBill(vendorName: string, invoiceNumber: string): Promise<boolean> {
    const vnorm = normalizeVendorName(vendorName);
    const invoice = invoiceNumber.trim();
    const existing = await db.select().from(apPaidBills);
    const match = existing.find((r) => normalizeVendorName(r.vendorName) === vnorm && r.invoiceNumber.trim() === invoice);
    if (!match) return false;
    await db.delete(apPaidBills).where(eq(apPaidBills.id, match.id));
    return true;
  }

  async getApPartialPayments(): Promise<ApPartialPayment[]> {
    return await db.select().from(apPartialPayments).orderBy(apPartialPayments.vendorName);
  }

  // Adds `amount` to the bill's cumulative paid-so-far total (upsert keyed on
  // normalized vendor + trimmed invoice so it survives re-imports).
  async applyApPartialPayment(vendorName: string, invoiceNumber: string, amount: number): Promise<ApPartialPayment> {
    const vendor = vendorName.trim();
    const invoice = invoiceNumber.trim();
    const vnorm = normalizeVendorName(vendor);
    const existing = await db.select().from(apPartialPayments);
    const match = existing.find((r) => normalizeVendorName(r.vendorName) === vnorm && r.invoiceNumber.trim() === invoice);
    if (match) {
      const newPaid = Math.round((Number(match.amountPaid) + amount) * 100) / 100;
      const [updated] = await db
        .update(apPartialPayments)
        .set({ amountPaid: String(newPaid), updatedAt: new Date() })
        .where(eq(apPartialPayments.id, match.id))
        .returning();
      return updated;
    }
    const [inserted] = await db
      .insert(apPartialPayments)
      .values({ vendorName: vendor, invoiceNumber: invoice, amountPaid: String(Math.round(amount * 100) / 100) })
      .returning();
    return inserted;
  }

  async removeApPartialPayment(vendorName: string, invoiceNumber: string): Promise<boolean> {
    const vnorm = normalizeVendorName(vendorName);
    const invoice = invoiceNumber.trim();
    const existing = await db.select().from(apPartialPayments);
    const match = existing.find((r) => normalizeVendorName(r.vendorName) === vnorm && r.invoiceNumber.trim() === invoice);
    if (!match) return false;
    await db.delete(apPartialPayments).where(eq(apPartialPayments.id, match.id));
    return true;
  }

  async getApMustPayBills(): Promise<ApMustPayBill[]> {
    return await db.select().from(apMustPayBills).orderBy(apMustPayBills.vendorName);
  }

  async addApMustPayBill(vendorName: string, invoiceNumber: string): Promise<ApMustPayBill> {
    const vendor = vendorName.trim();
    const invoice = invoiceNumber.trim();
    const vnorm = normalizeVendorName(vendor);
    const existing = await db.select().from(apMustPayBills);
    const match = existing.find((r) => normalizeVendorName(r.vendorName) === vnorm && r.invoiceNumber.trim() === invoice);
    if (match) return match;
    const [inserted] = await db.insert(apMustPayBills).values({ vendorName: vendor, invoiceNumber: invoice }).returning();
    return inserted;
  }

  async removeApMustPayBill(vendorName: string, invoiceNumber: string): Promise<boolean> {
    const vnorm = normalizeVendorName(vendorName);
    const invoice = invoiceNumber.trim();
    const existing = await db.select().from(apMustPayBills);
    const match = existing.find((r) => normalizeVendorName(r.vendorName) === vnorm && r.invoiceNumber.trim() === invoice);
    if (!match) return false;
    await db.delete(apMustPayBills).where(eq(apMustPayBills.id, match.id));
    return true;
  }

  async getMustPayLabels(): Promise<MustPayLabel[]> {
    return await db.select().from(mustPayLabels).orderBy(mustPayLabels.label);
  }

  async addMustPayLabel(label: string): Promise<MustPayLabel> {
    const clean = label.trim();
    const norm = normalizeVendorName(clean);
    const existing = await db.select().from(mustPayLabels);
    const match = existing.find((r) => normalizeVendorName(r.label) === norm);
    if (match) return match;
    const [inserted] = await db.insert(mustPayLabels).values({ label: clean }).returning();
    return inserted;
  }

  async removeMustPayLabel(label: string): Promise<boolean> {
    const norm = normalizeVendorName(label);
    const existing = await db.select().from(mustPayLabels);
    const match = existing.find((r) => normalizeVendorName(r.label) === norm);
    if (!match) return false;
    await db.delete(mustPayLabels).where(eq(mustPayLabels.id, match.id));
    return true;
  }

  async getMustPayCategories(): Promise<MustPayCategory[]> {
    return await db.select().from(mustPayCategories).orderBy(mustPayCategories.categoryName);
  }

  async addMustPayCategory(categoryName: string): Promise<MustPayCategory> {
    const clean = categoryName.trim();
    const norm = normalizeVendorName(clean);
    const existing = await db.select().from(mustPayCategories);
    const match = existing.find((r) => normalizeVendorName(r.categoryName) === norm);
    if (match) return match;
    const [inserted] = await db.insert(mustPayCategories).values({ categoryName: clean }).returning();
    return inserted;
  }

  async removeMustPayCategory(categoryName: string): Promise<boolean> {
    const norm = normalizeVendorName(categoryName);
    const existing = await db.select().from(mustPayCategories);
    const match = existing.find((r) => normalizeVendorName(r.categoryName) === norm);
    if (!match) return false;
    await db.delete(mustPayCategories).where(eq(mustPayCategories.id, match.id));
    return true;
  }

  // AR Customer History methods
  async getArCustomerHistory(): Promise<ArCustomerHistory[]> {
    return await db.select().from(arCustomerHistory).orderBy(arCustomerHistory.customerName);
  }

  async upsertArCustomerHistory(customerName: string, avgDaysToPay: number, invoiceCount: number, companyId?: string | null): Promise<ArCustomerHistory> {
    // Identify the customer by company id when we have one (so two customers
    // that share a name but have different ids stay separate); fall back to
    // matching by name for rows without a company id.
    const cid = companyId?.trim() || null;
    const [existing] = cid
      ? await db.select().from(arCustomerHistory).where(eq(arCustomerHistory.companyId, cid))
      : await db
          .select()
          .from(arCustomerHistory)
          .where(and(eq(arCustomerHistory.customerName, customerName), isNull(arCustomerHistory.companyId)));
    if (existing) {
      const [updated] = await db
        .update(arCustomerHistory)
        .set({ customerName, avgDaysToPay, invoiceCount, companyId: cid, lastUpdated: new Date() })
        .where(eq(arCustomerHistory.id, existing.id))
        .returning();
      return updated;
    }
    const [created] = await db
      .insert(arCustomerHistory)
      .values({ customerName, avgDaysToPay, invoiceCount, companyId: cid })
      .returning();
    return created;
  }

  async getManualOutflows(): Promise<ManualOutflow[]> {
    return await db.select().from(manualOutflows).orderBy(manualOutflows.startDate);
  }

  async createManualOutflow(outflow: InsertManualOutflow): Promise<ManualOutflow> {
    const [created] = await db.insert(manualOutflows).values(outflow).returning();
    return created;
  }

  async updateManualOutflow(id: number, outflow: Partial<InsertManualOutflow>): Promise<ManualOutflow | undefined> {
    const [updated] = await db
      .update(manualOutflows)
      .set(outflow)
      .where(eq(manualOutflows.id, id))
      .returning();
    return updated;
  }

  async deleteManualOutflow(id: number): Promise<void> {
    await db.delete(manualOutflows).where(eq(manualOutflows.id, id));
  }

  async getMonthlyForecasts(): Promise<MonthlyForecast[]> {
    return await db.select().from(monthlyForecasts).orderBy(monthlyForecasts.month);
  }

  // Replace only ONE entity scope's rows (entityId 0 = default scope). Other
  // entities' typed forecasts must survive a re-import untouched.
  async replaceMonthlyForecasts(forecasts: InsertMonthlyForecast[], entityId: number = 0): Promise<MonthlyForecast[]> {
    return await db.transaction(async (tx) => {
      await tx.delete(monthlyForecasts).where(eq(monthlyForecasts.entityId, entityId));
      if (forecasts.length === 0) return [];
      return await tx.insert(monthlyForecasts).values(forecasts).returning();
    });
  }

  // Add to the existing forecast: only the (month, category) pairs in this batch
  // are overwritten; everything else (e.g. a prior inflows-only import) is kept.
  async mergeMonthlyForecasts(forecasts: InsertMonthlyForecast[]): Promise<MonthlyForecast[]> {
    return await db.transaction(async (tx) => {
      for (const f of forecasts) {
        await tx
          .delete(monthlyForecasts)
          .where(and(
            eq(monthlyForecasts.month, f.month),
            eq(monthlyForecasts.entityId, f.entityId ?? 0),
            sql`lower(${monthlyForecasts.label}) = lower(${f.label})`,
          ));
      }
      if (forecasts.length > 0) await tx.insert(monthlyForecasts).values(forecasts);
      return await tx.select().from(monthlyForecasts).orderBy(monthlyForecasts.month);
    });
  }

  // Replace a rectangular slice of the forecast: every (month, label) pair where
  // month is in `months` AND label is in `labels` is deleted, then `forecasts`
  // are inserted. This lets the typed grid own its rows/columns precisely while
  // leaving Excel-imported months/labels outside the grid untouched.
  async replaceMonthlyForecastScope(months: string[], labels: string[], forecasts: InsertMonthlyForecast[], entityId = 0): Promise<MonthlyForecast[]> {
    return await db.transaction(async (tx) => {
      if (months.length > 0 && labels.length > 0) {
        const lowerLabels = labels.map((l) => l.toLowerCase());
        await tx
          .delete(monthlyForecasts)
          .where(and(
            inArray(monthlyForecasts.month, months),
            eq(monthlyForecasts.entityId, entityId),
            inArray(sql`lower(${monthlyForecasts.label})`, lowerLabels),
          ));
      }
      if (forecasts.length > 0) await tx.insert(monthlyForecasts).values(forecasts);
      return await tx.select().from(monthlyForecasts).orderBy(monthlyForecasts.month);
    });
  }

  // Clear typed forecasts for one entity scope, or everything when entityId is undefined.
  async deleteAllMonthlyForecasts(entityId?: number): Promise<void> {
    if (entityId === undefined) {
      await db.delete(monthlyForecasts);
    } else {
      await db.delete(monthlyForecasts).where(eq(monthlyForecasts.entityId, entityId));
    }
  }

  async deleteMonthlyForecastsByLabel(label: string, from?: string, to?: string, entityId?: number): Promise<number> {
    const conds = [eq(monthlyForecasts.label, label)];
    if (from) conds.push(gte(monthlyForecasts.month, from));
    if (to) conds.push(lte(monthlyForecasts.month, to));
    if (entityId !== undefined) conds.push(eq(monthlyForecasts.entityId, entityId));
    const deleted = await db.delete(monthlyForecasts).where(and(...conds)).returning({ id: monthlyForecasts.id });
    return deleted.length;
  }

  async getExpectedBillings(): Promise<ExpectedBilling[]> {
    return await db.select().from(expectedBillings).orderBy(expectedBillings.month);
  }

  async upsertExpectedBilling(month: string, amount: string, entityId = 0): Promise<ExpectedBilling> {
    const [saved] = await db
      .insert(expectedBillings)
      .values({ month, amount, entityId })
      .onConflictDoUpdate({
        target: [expectedBillings.month, expectedBillings.entityId],
        set: { amount, updatedAt: new Date() },
      })
      .returning();
    return saved;
  }

  async deleteExpectedBilling(id: number): Promise<void> {
    await db.delete(expectedBillings).where(eq(expectedBillings.id, id));
  }

  async getBillingCollectionRates(): Promise<BillingCollectionRate[]> {
    return await db.select().from(billingCollectionRates).orderBy(billingCollectionRates.monthOffset);
  }

  async replaceBillingCollectionRates(rates: InsertBillingCollectionRate[]): Promise<BillingCollectionRate[]> {
    return await db.transaction(async (tx) => {
      await tx.delete(billingCollectionRates);
      if (rates.length === 0) return [];
      return await tx.insert(billingCollectionRates).values(rates).returning();
    });
  }

  // Merge one or more category names into a single target category. Repoints
  // every place a category is stored by name (AP aging, vendor memory, manual
  // items, monthly forecast labels) and consolidates the canonical categories
  // table (repointing transactions/rules then deleting the duplicate rows).
  async mergeCategories(fromNames: string[], into: string): Promise<{ apUpdated: number; vendorUpdated: number; manualUpdated: number; monthlyForecastsUpdated: number; transactionsUpdated: number; rulesUpdated: number; categoriesRemoved: number; }> {
    const intoName = into.trim();
    return await db.transaction(async (tx) => {
      let [intoCat] = await tx.select().from(categories).where(sql`lower(${categories.name}) = lower(${intoName})`);
      if (!intoCat) {
        [intoCat] = await tx.insert(categories).values({ name: intoName }).returning();
      }

      let apUpdated = 0, vendorUpdated = 0, manualUpdated = 0, monthlyForecastsUpdated = 0;
      let transactionsUpdated = 0, rulesUpdated = 0, categoriesRemoved = 0;

      for (const raw of fromNames) {
        const from = raw.trim();
        if (!from || from.toLowerCase() === intoName.toLowerCase()) continue;

        // Canonical categories table: repoint transactions/rules then remove dupes.
        const fromCats = await tx.select().from(categories).where(sql`lower(${categories.name}) = lower(${from})`);
        for (const fc of fromCats) {
          if (fc.id === intoCat.id) continue;
          const t = await tx.update(transactions).set({ categoryId: intoCat.id }).where(eq(transactions.categoryId, fc.id)).returning({ id: transactions.id });
          transactionsUpdated += t.length;
          const r = await tx.update(rules).set({ categoryId: intoCat.id }).where(eq(rules.categoryId, fc.id)).returning({ id: rules.id });
          rulesUpdated += r.length;
          await tx.delete(categories).where(eq(categories.id, fc.id));
          categoriesRemoved++;
        }

        // AP aging category labels.
        const ap = await tx.update(apAging).set({ category: intoName }).where(sql`lower(${apAging.category}) = lower(${from})`).returning({ id: apAging.id });
        apUpdated += ap.length;

        // Vendor category memory.
        const vc = await tx.update(vendorCategories).set({ category: intoName, updatedAt: new Date() }).where(sql`lower(${vendorCategories.category}) = lower(${from})`).returning({ id: vendorCategories.id });
        vendorUpdated += vc.length;

        // Manual forecast item categories.
        const mo = await tx.update(manualOutflows).set({ category: intoName }).where(sql`lower(${manualOutflows.category}) = lower(${from})`).returning({ id: manualOutflows.id });
        manualUpdated += mo.length;

        // Manual items with NO category show their name as the label on
        // reports, so merging that name assigns the kept category to them.
        const moByName = await tx.update(manualOutflows).set({ category: intoName }).where(sql`(${manualOutflows.category} IS NULL OR trim(${manualOutflows.category}) = '') AND lower(trim(${manualOutflows.name})) = lower(${from})`).returning({ id: manualOutflows.id });
        manualUpdated += moByName.length;

        // Monthly forecast labels (handle (month,label) unique collisions by summing).
        const fromRows = await tx.select().from(monthlyForecasts).where(sql`lower(${monthlyForecasts.label}) = lower(${from})`);
        for (const fr of fromRows) {
          const [existing] = await tx.select().from(monthlyForecasts).where(and(eq(monthlyForecasts.month, fr.month), sql`lower(${monthlyForecasts.label}) = lower(${intoName})`));
          if (existing && existing.id !== fr.id) {
            const sum = Number(existing.amount) + Number(fr.amount);
            await tx.update(monthlyForecasts).set({ amount: String(sum), updatedAt: new Date() }).where(eq(monthlyForecasts.id, existing.id));
            await tx.delete(monthlyForecasts).where(eq(monthlyForecasts.id, fr.id));
          } else {
            await tx.update(monthlyForecasts).set({ label: intoName, updatedAt: new Date() }).where(eq(monthlyForecasts.id, fr.id));
          }
          monthlyForecastsUpdated++;
        }
      }

      return { apUpdated, vendorUpdated, manualUpdated, monthlyForecastsUpdated, transactionsUpdated, rulesUpdated, categoriesRemoved };
    });
  }

  // Category labels that are in use somewhere (AP bills, vendor memory, manual
  // items, monthly forecasts) but have NO matching row in the categories table.
  // These "orphan" labels show up in reports like the Forecast Breakdown but
  // can't be managed on the Categories page, so we surface them so they can be
  // merged into a real category.
  async getOrphanCategoryLabels(): Promise<string[]> {
    const result = await db.execute(sql`
      SELECT DISTINCT t.label AS label FROM (
        SELECT category AS label FROM ap_aging WHERE category IS NOT NULL AND trim(category) <> ''
        UNION
        SELECT category AS label FROM vendor_categories WHERE category IS NOT NULL AND trim(category) <> ''
        UNION
        SELECT category AS label FROM manual_outflows WHERE category IS NOT NULL AND trim(category) <> ''
        UNION
        SELECT trim(name) AS label FROM manual_outflows WHERE (category IS NULL OR trim(category) = '') AND trim(name) <> ''
        UNION
        SELECT label AS label FROM monthly_forecasts WHERE label IS NOT NULL AND trim(label) <> ''
      ) t
      WHERE NOT EXISTS (SELECT 1 FROM categories c WHERE lower(c.name) = lower(t.label))
      ORDER BY label
    `);
    return (result.rows as { label: string }[]).map((r) => r.label);
  }
}

export const storage = new DatabaseStorage();
