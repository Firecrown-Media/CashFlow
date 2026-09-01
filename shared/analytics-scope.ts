/**
 * Subsidiary scoping helpers for the Analytics page.
 *
 * Transactions carry a nullable `subsidiaryId` (legacy `subsidiaries` table),
 * while the Cash Forecast engine scopes by the separate `entities` table.
 * These helpers keep both worlds consistent:
 *
 * - `matchesSubsidiaryFilter` is the single predicate every transaction-backed
 *   Analytics chart uses to honor the page's subsidiary selector.
 * - `resolveEntityFilterForSubsidiary` maps the selected subsidiary to a
 *   forecast entity scope by normalized-name matching (legal suffixes like
 *   "LLC"/"Inc"/"Ltd" are ignored), so Forecast vs Actual can pass the right
 *   scope instead of hard-coding all entities. Returns null when there is no
 *   unambiguous match — callers should fall back to "all" and say so in the UI.
 */

/** Value of the Analytics subsidiary selector: "all", "none", or comma-separated subsidiary ids. */
export type SubsidiaryFilterValue = string;

/** True when a transaction's subsidiaryId passes the Analytics subsidiary selector. */
export function matchesSubsidiaryFilter(
  subsidiaryId: number | null | undefined,
  filter: SubsidiaryFilterValue,
): boolean {
  if (filter === "all") return true;
  if (filter === "none") return subsidiaryId == null;
  const ids = filter.split(",").map((value) => parseInt(value, 10)).filter(Number.isFinite);
  if (ids.length === 0) return true;
  return subsidiaryId != null && ids.includes(subsidiaryId);
}

/** Legal-suffix tokens ignored when comparing subsidiary and entity names. */
const LEGAL_SUFFIX_TOKENS = new Set([
  "llc", "inc", "ltd", "llp", "lp", "co", "corp", "corporation",
  "company", "incorporated", "limited",
]);

/** Lowercase, strip punctuation, drop legal-suffix tokens ("Montague Jetson LLC" -> "montague jetson"). */
export function normalizeCompanyName(name: string): string {
  const tokens = name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => !LEGAL_SUFFIX_TOKENS.has(t));
  return tokens.join(" ");
}

export interface NamedRecord {
  id: number;
  name: string;
}

/** Minimal transaction shape needed by the cash aggregation helpers. */
export interface ScopedTxn {
  date: string | Date;
  amount: string | number;
  categoryId: number | null;
  subsidiaryId: number | null;
}

export interface CashAggregationOptions {
  subsidiaryFilter: SubsidiaryFilterValue;
  excludedCategoryIds: Set<number>;
  /** Transactions to skip entirely (e.g. line-of-credit draws). */
  isExcludedTxn?: (t: ScopedTxn) => boolean;
}

const monthKeyOf = (date: string | Date): string => {
  const d = new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

const passes = (t: ScopedTxn, opts: CashAggregationOptions): boolean => {
  if (!matchesSubsidiaryFilter(t.subsidiaryId, opts.subsidiaryFilter)) return false;
  if (t.categoryId == null) return false;
  if (opts.excludedCategoryIds.has(t.categoryId)) return false;
  if (opts.isExcludedTxn?.(t)) return false;
  return true;
};

/**
 * Signed YTD net cash through `throughMonth` ("YYYY-MM"), for the Cash vs P&L
 * YTD totals. Applies the subsidiary filter and category exclusions.
 */
export function computeCvpYtdNetCash(
  transactions: ScopedTxn[],
  throughMonth: string,
  opts: CashAggregationOptions,
): number {
  const [year] = throughMonth.split("-").map(Number);
  let cash = 0;
  for (const t of transactions) {
    const key = monthKeyOf(t.date);
    if (!key.startsWith(`${year}-`) || key > throughMonth) continue;
    if (!passes(t, opts)) continue;
    cash += Number(t.amount);
  }
  return cash;
}

/**
 * Per-month cash inflow/outflow magnitudes keyed "YYYY-MM", for the Cash vs
 * P&L monthly variance chart. Applies the subsidiary filter and exclusions.
 */
export function computeMonthlyCashFlows(
  transactions: ScopedTxn[],
  opts: CashAggregationOptions,
): { cashIn: Map<string, number>; cashOut: Map<string, number> } {
  const cashIn = new Map<string, number>();
  const cashOut = new Map<string, number>();
  for (const t of transactions) {
    if (!passes(t, opts)) continue;
    const key = monthKeyOf(t.date);
    const amt = Number(t.amount);
    if (amt >= 0) cashIn.set(key, (cashIn.get(key) ?? 0) + amt);
    else cashOut.set(key, (cashOut.get(key) ?? 0) + Math.abs(amt));
  }
  return { cashIn, cashOut };
}

/**
 * Resolve the forecast entity scope for the selected subsidiary.
 *
 * Returns:
 * - "all" when the selector is "all" (every entity, matching the Forecast tab).
 * - the matching entity id when exactly one entity's normalized name equals the
 *   selected subsidiary's normalized name.
 * - null when the selector is "none", the subsidiary is unknown, or no/multiple
 *   entities match — the caller should fall back to all entities and surface an
 *   all-entities indicator.
 */
export function resolveEntityFilterForSubsidiary(
  filter: SubsidiaryFilterValue,
  subsidiaries: NamedRecord[],
  entities: NamedRecord[],
): "all" | number | number[] | null {
  if (filter === "all") return "all";
  if (filter === "none") return null;
  const ids = filter.split(",").map((value) => parseInt(value, 10)).filter(Number.isFinite);
  if (ids.length === 0) return "all";
  const matchedEntityIds: number[] = [];
  for (const id of ids) {
    const subsidiary = subsidiaries.find((s) => s.id === id);
    if (!subsidiary) return null;
    const key = normalizeCompanyName(subsidiary.name);
    if (!key) return null;
    const matches = entities.filter((e) => normalizeCompanyName(e.name) === key);
    if (matches.length !== 1) return null;
    matchedEntityIds.push(matches[0].id);
  }
  return matchedEntityIds.length === 1 ? matchedEntityIds[0] : matchedEntityIds;
}
