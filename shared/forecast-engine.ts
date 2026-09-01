/**
 * Shared forecast computation engine.
 *
 * The entity-filtering helpers, cash-event builder, and period aggregator are
 * extracted from client/src/pages/Forecast.tsx so that server-side integration
 * tests can exercise the EXACT same code path that the production forecast uses.
 *
 * Forecast.tsx imports buildForecastEvents and computeForecastPeriods from here
 * and calls them inside its useMemo / computeForecast wrappers. Any change to
 * the per-entity filtering, event construction, or aggregation must be made in
 * this file — Forecast.tsx delegates to these functions, so tests automatically
 * cover the updated logic.
 */

import { addDays, format, startOfMonth } from "date-fns";
import { isExcludedArPub, isMotionMuseumCategory } from "./schema";
import type {
  ApAging,
  ArAging,
  ManualOutflow,
  MonthlyForecast,
  BankBalance,
  CreditCard,
  CreditCardPayment,
  ApInstallment,
} from "./schema";

// ---------------------------------------------------------------------------
// Local helpers (mirrors of Forecast.tsx)
// ---------------------------------------------------------------------------

/** Parse a stored date string as a plain local calendar date (no UTC offset). */
export function parseLocalDate(value: string | Date): Date {
  const s = value instanceof Date ? value.toISOString() : String(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(s);
}

/** Sunday-based week-start key "YYYY-MM-DD". */
export function weekStartKey(d: Date): string {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - x.getDay());
  const y = x.getFullYear();
  const mo = String(x.getMonth() + 1).padStart(2, "0");
  const day = String(x.getDate()).padStart(2, "0");
  return `${y}-${mo}-${day}`;
}

/** Normalise a name for matching (lowercase, trim, collapse whitespace). */
export function normalizeKey(name: string): string {
  return (name || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function isWeekKey(s: string): boolean {
  const m = (s || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return (
    !isNaN(d.getTime()) &&
    d.getFullYear() === Number(m[1]) &&
    d.getMonth() === Number(m[2]) - 1 &&
    d.getDate() === Number(m[3])
  );
}

// ---------------------------------------------------------------------------
// Entity filter helpers  (mirrors of Forecast.tsx lines 354-355)
// ---------------------------------------------------------------------------

/** null / 0 → defaultEntityId; any other id → itself. */
export function resolveEntityId(
  id: number | null | undefined,
  defaultEntityId: number,
): number {
  return id == null || id === 0 ? defaultEntityId : id;
}

/**
 * Entity view selector: "all", a single entity id, or a set of entity ids
 * (partial roll-up — e.g. Firecrown + Anteater combined).
 */
export type EntityFilter = "all" | number | number[];

/** True when storedId belongs to the current entity view. */
export function entityMatchesFilter(
  storedId: number | null | undefined,
  filter: EntityFilter,
  defaultEntityId: number,
): boolean {
  if (filter === "all") return true;
  const resolved = resolveEntityId(storedId, defaultEntityId);
  if (Array.isArray(filter)) return filter.includes(resolved);
  return resolved === filter;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CashEvent = {
  date: Date;
  arIn: number;
  apOut: number;
  manualOut: number;
  manualIn: number;
  apCategory?: string;
  manualCategory?: string;
  manualInCategory?: string;
  apId?: number;
  arId?: number;
  apVendor?: string;
  mustPay?: boolean;
};

export type MustPayItem = {
  name: string;
  category: string;
  amount: number;
  date: Date | null;
  kind: "ap" | "manual" | "forecast";
};

export type PeriodResult = {
  periodStart: Date;
  periodLabel: string;
  beginningBalance: number;
  arIn: number;
  apOut: number;
  manualOut: number;
  manualIn: number;
  totalIn: number;
  totalOut: number;
  apByCategory: Record<string, number>;
  manualByCategory: Record<string, number>;
  manualInByCategory: Record<string, number>;
  apIdsByCategory: Record<string, number[]>;
  apAmountsById: Record<number, number>;
  arIds: number[];
  excelIn: number;
  excelOut: number;
  excelInByCategory: Record<string, number>;
  excelOutByCategory: Record<string, number>;
  net: number;
  endingBalance: number;
  mustPayOut: number;
  mustPayItems: MustPayItem[];
  otherOut: number;
  endingMustPayBalance: number;
};

// ---------------------------------------------------------------------------
// buildForecastEvents
//
// Mirrors Forecast.tsx forecastEvents useMemo (lines 1820-1967).
// Inputs must already be entity-filtered by the caller.
// ---------------------------------------------------------------------------

export interface BuildForecastEventsInput {
  /** Entity-filtered AP bills. */
  apAging: ApAging[];
  /** Entity-filtered AR rows with a pre-computed projected collection date. */
  arWithProjectedDates: Array<ArAging & { projectedCollectionDate: Date }>;
  /**
   * Manual outflow rows visible to the current entity view. For intercompany
   * transfers this includes rows where the receiving entity is the current one
   * (they appear as an inflow leg). The entity filter is still needed inside
   * to decide which legs apply.
   */
  manualOutflows: ManualOutflow[];
  /** Entity-filtered credit-card scheduled paydowns. */
  creditCardPayments: CreditCardPayment[];
  /** Current entity selector value — used to resolve transfer legs. */
  entityFilter: EntityFilter;
  defaultEntityId: number;
  paidSet: Set<string>;              // "vendor||invoice" keys of manually-paid bills
  partialMap: Map<string, number>;   // "vendor||invoice" → amount already paid
  uncollectableSet: Set<string>;     // normalised customer names
  mustPaySet: Set<string>;           // "vendor||invoice" must-pay keys
  mustPayCategorySet: Set<string>;   // normalised category names
  installmentsByInvoice: Map<string, ApInstallment[]>;
}

export function buildForecastEvents(input: BuildForecastEventsInput): CashEvent[] {
  const {
    apAging, arWithProjectedDates, manualOutflows, creditCardPayments,
    entityFilter, defaultEntityId,
    paidSet, partialMap, uncollectableSet, mustPaySet, mustPayCategorySet,
    installmentsByInvoice,
  } = input;

  if (
    apAging.length === 0 &&
    arWithProjectedDates.length === 0 &&
    manualOutflows.length === 0 &&
    creditCardPayments.length === 0
  ) return [];

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const events: CashEvent[] = [];

  // ── AR inflows ────────────────────────────────────────────────────────────
  arWithProjectedDates.forEach(ar => {
    if (ar.inCollections || ar.writtenOff || Number(ar.amount) <= 0) return;
    if (isExcludedArPub(ar.pubs)) return;
    if (uncollectableSet.has(normalizeKey(ar.customerName))) return;
    const collDate = new Date(ar.projectedCollectionDate.getTime());
    if (collDate < today) collDate.setTime(today.getTime());
    events.push({ date: collDate, arIn: Number(ar.amount), apOut: 0, manualOut: 0, manualIn: 0, arId: ar.id });
  });

  // ── AP outflows ───────────────────────────────────────────────────────────
  apAging.forEach(ap => {
    if (isMotionMuseumCategory(ap.category)) return;
    if (ap.creditCardId) return;
    const paidKey = `${normalizeKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`;
    if (paidSet.has(paidKey)) return;
    const billRemaining = Math.max(
      0,
      Math.round((Number(ap.amount) - (partialMap.get(paidKey) || 0)) * 100) / 100,
    );
    if (billRemaining <= 0.005) return;
    const planKey = paidKey;
    const isMustPay =
      mustPaySet.has(paidKey) ||
      mustPayCategorySet.has(normalizeKey(ap.category || "Uncategorized"));
    const plan = installmentsByInvoice.get(planKey);
    if (plan && plan.length > 0) {
      let planned = 0;
      let budget = billRemaining;
      [...plan]
        .sort((a, b) => new Date(a.payDate).getTime() - new Date(b.payDate).getTime())
        .forEach(inst => {
          if (budget <= 0.005) return;
          const payDate = parseLocalDate(inst.payDate);
          if (payDate < today) payDate.setTime(today.getTime());
          const amt = Math.min(Number(inst.amount), budget);
          budget = Math.round((budget - amt) * 100) / 100;
          planned += amt;
          events.push({
            date: payDate, arIn: 0, apOut: amt, manualOut: 0, manualIn: 0,
            apCategory: ap.category || "Uncategorized", apId: ap.id,
            apVendor: ap.vendorName, mustPay: isMustPay,
          });
        });
      const remainder = Math.round((billRemaining - planned) * 100) / 100;
      if (remainder > 0.005) {
        const payDate = ap.overridePayDate
          ? parseLocalDate(ap.overridePayDate)
          : parseLocalDate(ap.dueDate);
        if (payDate < today) payDate.setTime(today.getTime());
        events.push({
          date: payDate, arIn: 0, apOut: remainder, manualOut: 0, manualIn: 0,
          apCategory: ap.category || "Uncategorized", apId: ap.id,
          apVendor: ap.vendorName, mustPay: isMustPay,
        });
      }
      return;
    }
    const payDate = ap.overridePayDate
      ? parseLocalDate(ap.overridePayDate)
      : parseLocalDate(ap.dueDate);
    if (payDate < today) payDate.setTime(today.getTime());
    events.push({
      date: payDate, arIn: 0, apOut: billRemaining, manualOut: 0, manualIn: 0,
      apCategory: ap.category || "Uncategorized", apId: ap.id,
      apVendor: ap.vendorName, mustPay: isMustPay,
    });
  });

  // ── Manual outflows + intercompany transfers ───────────────────────────────
  manualOutflows.forEach(outflow => {
    const amount = Number(outflow.amount);
    const start = parseLocalDate(outflow.startDate);
    const isTransfer = outflow.transferToEntityId != null;
    const label = (outflow.category && outflow.category.trim()) || outflow.name;
    const match = (id: number | null | undefined) =>
      entityMatchesFilter(id, entityFilter, defaultEntityId);

    const legs: Array<"in" | "out"> = [];
    if (!isTransfer) {
      legs.push(outflow.direction === "inflow" ? "in" : "out");
    } else {
      if (match(outflow.entityId)) legs.push("out");
      if (match(outflow.transferToEntityId)) legs.push("in");
    }
    if (legs.length === 0) return;

    const mkEvent = (date: Date, dir: "in" | "out"): CashEvent =>
      dir === "in"
        ? { date, arIn: 0, apOut: 0, manualOut: 0, manualIn: amount, manualInCategory: label }
        : {
            date, arIn: 0, apOut: 0, manualOut: amount, manualIn: 0,
            manualCategory: label,
            mustPay: outflow.mustPay || mustPayCategorySet.has(normalizeKey(label)),
          };

    const pushLegs = (d: Date) => legs.forEach(dir => events.push(mkEvent(new Date(d), dir)));

    if (outflow.frequency === "once") {
      const d = new Date(start);
      if (d < today) d.setTime(today.getTime());
      pushLegs(d);
    } else if (["weekly", "biweekly", "twice_monthly", "bimonthly", "monthly"].includes(outflow.frequency)) {
      const end = outflow.endDate
        ? parseLocalDate(outflow.endDate)
        : new Date(today.getTime() + 365 * 24 * 60 * 60 * 1000);
      if (outflow.frequency === "twice_monthly") {
        // Derive two calendar-day anchors from the start date and a date
        // 15 days later, then repeat those two days every calendar month.
        // Example: Aug 26 start → Aug 26, then Sep 10 & 26, Oct 10 & 26.
        // This guarantees no more than two occurrences in a calendar month,
        // unlike a rolling "every 15 days" schedule.
        const secondAnchor = new Date(start);
        secondAnchor.setDate(secondAnchor.getDate() + 15);
        const anchorDays = [start.getDate(), secondAnchor.getDate()].sort((a, b) => a - b);
        let monthCursor = new Date(start.getFullYear(), start.getMonth(), 1);
        let safetyCounter = 0;
        while (monthCursor <= end && safetyCounter < 1000) {
          const year = monthCursor.getFullYear();
          const month = monthCursor.getMonth();
          const lastDay = new Date(year, month + 1, 0).getDate();
          const usedDates = new Set<number>();
          for (const anchorDay of anchorDays) {
            const day = Math.min(anchorDay, lastDay);
            if (usedDates.has(day)) continue;
            usedDates.add(day);
            const occurrence = new Date(year, month, day);
            if (occurrence >= start && occurrence >= today && occurrence <= end) {
              pushLegs(occurrence);
            }
          }
          monthCursor = new Date(year, month + 1, 1);
          safetyCounter++;
        }
        return;
      }
      // Month-based frequencies must anchor to the START date's day-of-month
      // and clamp to month end (e.g. a bimonthly item starting 07/31 recurs on
      // 09/30, 11/30, 01/31 — NOT "September 31" which rolls over to Oct 1).
      const addMonthsClamped = (base: Date, months: number): Date => {
        const y = base.getFullYear();
        const m = base.getMonth() + months;
        const lastDay = new Date(y, m + 1, 0).getDate();
        return new Date(y, m, Math.min(base.getDate(), lastDay));
      };
      let current = new Date(start);
      let safetyCounter = 0;
      while (current <= end && safetyCounter < 1000) {
        if (current >= today) pushLegs(current);
        safetyCounter++;
        if (outflow.frequency === "weekly") {
          current.setDate(current.getDate() + 7);
        } else if (outflow.frequency === "biweekly") {
          current.setDate(current.getDate() + 14);
        } else if (outflow.frequency === "bimonthly") {
          current = addMonthsClamped(start, 2 * safetyCounter);
        } else if (outflow.frequency === "monthly") {
          current = addMonthsClamped(start, safetyCounter);
        }
      }
    }
  });

  // ── Credit-card scheduled paydowns ────────────────────────────────────────
  creditCardPayments.forEach(p => {
    const amount = Number(p.amount);
    if (!(amount > 0) || p.paid) return;
    const payDate = parseLocalDate(p.payDate);
    if (payDate < today) payDate.setTime(today.getTime());
    events.push({
      date: payDate, arIn: 0, apOut: 0, manualOut: amount, manualIn: 0,
      manualCategory: "Credit Card Payments",
      mustPay: mustPayCategorySet.has(normalizeKey("Credit Card Payments")),
    });
  });

  return events;
}

// ---------------------------------------------------------------------------
// computeForecastPeriods
//
// Mirrors Forecast.tsx computeForecast closure (lines 2090-2338).
// ---------------------------------------------------------------------------

export interface ComputePeriodsInput {
  /** Output of buildForecastEvents (already entity-scoped). */
  events: CashEvent[];
  /** Typed forecast rows grouped by Sunday week-start key. */
  excelByWeek: Map<string, Pick<MonthlyForecast, "month" | "label" | "amount">[]>;
  /** Expected AR billing collections by "YYYY-MM" month key. */
  billingCollectionsByMonth: Map<string, number>;
  /** Starting bank balance for this entity view. */
  startingBalance: number;
  mustPayLabelSet: Set<string>;
  mustPayCategorySet: Set<string>;
  /** Dollar-weighted customer payment-day profile for weekly billing spread. */
  payDayWeights: Array<{ day: number; weight: number }>;
  mode: "monthly" | "weekly";
  showBeyond2026: boolean;
  /**
   * Normalised AP vendor name to scope events; "" = no filter (full forecast).
   */
  vendorKey?: string;
}

export function computeForecastPeriods(input: ComputePeriodsInput): PeriodResult[] {
  const {
    events, excelByWeek, billingCollectionsByMonth,
    startingBalance, mustPayLabelSet, mustPayCategorySet,
    payDayWeights, mode, showBeyond2026, vendorKey = "",
  } = input;

  const isMonthly = mode === "monthly";

  const scopedEvents = (vendorKey
    ? events.filter(e => e.apVendor && normalizeKey(e.apVendor) === vendorKey)
    : events
  ).filter(e => showBeyond2026 || e.date.getFullYear() <= 2026);

  const excelWeeks = (!vendorKey) ? new Set(excelByWeek.keys()) : new Set<string>();
  const billingMonths = (!vendorKey) ? billingCollectionsByMonth : new Map<string, number>();

  if (scopedEvents.length === 0 && excelWeeks.size === 0 && billingMonths.size === 0) return [];

  type PeriodAccum = {
    periodStart: Date;
    arIn: number; apOut: number; manualOut: number; manualIn: number; mustPayOut: number;
    apByCategory: Record<string, number>;
    manualByCategory: Record<string, number>;
    manualInByCategory: Record<string, number>;
    apIdsByCategory: Record<string, number[]>;
    arIds: number[];
    apAmountsById: Record<number, number>;
    excelInByCategory: Record<string, number>;
    excelOutByCategory: Record<string, number>;
    mustPayItems: MustPayItem[];
  };

  const emptyPeriod = (periodStart: Date): PeriodAccum => ({
    periodStart: new Date(periodStart),
    arIn: 0, apOut: 0, manualOut: 0, manualIn: 0, mustPayOut: 0,
    apByCategory: {}, manualByCategory: {}, manualInByCategory: {},
    apIdsByCategory: {}, arIds: [], apAmountsById: {},
    excelInByCategory: {}, excelOutByCategory: {}, mustPayItems: [],
  });

  const periodMap = new Map<string, PeriodAccum>();

  // Bucket events into periods
  scopedEvents.forEach(event => {
    let periodKey: string;
    let periodStart: Date;
    if (isMonthly) {
      periodStart = startOfMonth(event.date);
      periodKey = format(periodStart, "yyyy-MM");
    } else {
      const d = new Date(event.date);
      const day = d.getDay();
      const diff = d.getDate() - day;
      periodStart = new Date(d.setDate(diff));
      periodStart.setHours(0, 0, 0, 0);
      periodKey = format(periodStart, "yyyy-MM-dd");
    }
    if (!periodMap.has(periodKey)) periodMap.set(periodKey, emptyPeriod(periodStart));
    const period = periodMap.get(periodKey)!;
    period.arIn += event.arIn;
    period.apOut += event.apOut;
    period.manualOut += event.manualOut;
    period.manualIn += event.manualIn;
    if (event.mustPay) {
      period.mustPayOut += event.apOut + event.manualOut;
      if (event.apOut > 0) period.mustPayItems.push({ name: event.apVendor || "AP Bill", category: event.apCategory || "Uncategorized", amount: event.apOut, date: event.date, kind: "ap" });
      if (event.manualOut > 0) period.mustPayItems.push({ name: event.manualCategory || "Manual Item", category: event.manualCategory || "Uncategorized", amount: event.manualOut, date: event.date, kind: "manual" });
    }
    if (event.apOut > 0 && event.apCategory) {
      period.apByCategory[event.apCategory] = (period.apByCategory[event.apCategory] || 0) + event.apOut;
      if (event.apId != null) {
        if (!period.apIdsByCategory[event.apCategory]) period.apIdsByCategory[event.apCategory] = [];
        period.apIdsByCategory[event.apCategory].push(event.apId);
        period.apAmountsById[event.apId] = (period.apAmountsById[event.apId] || 0) + event.apOut;
      }
    }
    if (event.arIn > 0 && event.arId != null) period.arIds.push(event.arId);
    if (event.manualOut > 0 && event.manualCategory) period.manualByCategory[event.manualCategory] = (period.manualByCategory[event.manualCategory] || 0) + event.manualOut;
    if (event.manualIn > 0 && event.manualInCategory) period.manualInByCategory[event.manualInCategory] = (period.manualInByCategory[event.manualInCategory] || 0) + event.manualIn;
  });

  // Merge typed/grid forecast rows (additive)
  if (!vendorKey) {
    for (const [week, rows] of Array.from(excelByWeek.entries())) {
      if (!isWeekKey(week)) continue;
      const weekDate = new Date(`${week}T00:00:00`);
      const periodStart = isMonthly ? startOfMonth(weekDate) : weekDate;
      const periodKey = isMonthly ? format(periodStart, "yyyy-MM") : week;
      if (!periodMap.has(periodKey)) periodMap.set(periodKey, emptyPeriod(periodStart));
      const period = periodMap.get(periodKey)!;
      for (const row of rows) {
        const amt = Number(row.amount);
        if (amt >= 0) {
          period.excelInByCategory[row.label] = (period.excelInByCategory[row.label] || 0) + amt;
        } else {
          period.excelOutByCategory[row.label] = (period.excelOutByCategory[row.label] || 0) + Math.abs(amt);
          if (mustPayLabelSet.has(normalizeKey(row.label)) || mustPayCategorySet.has(normalizeKey(row.label))) {
            period.mustPayOut += Math.abs(amt);
            period.mustPayItems.push({ name: row.label, category: row.label, amount: Math.abs(amt), date: null, kind: "forecast" });
          }
        }
      }
    }
  }

  // Merge expected AR billing collections
  for (const [monthKey, amt] of Array.from(billingMonths.entries())) {
    if (!(amt > 0)) continue;
    const [y, mo] = monthKey.split("-").map(Number);
    if (!showBeyond2026 && y > 2026) continue;
    const monthStart = new Date(y, mo - 1, 1);
    if (isMonthly) {
      const periodKey = monthKey;
      if (!periodMap.has(periodKey)) periodMap.set(periodKey, emptyPeriod(monthStart));
      const period = periodMap.get(periodKey)!;
      period.excelInByCategory["Expected AR Collections"] =
        (period.excelInByCategory["Expected AR Collections"] || 0) + amt;
    } else {
      const nowWk = weekStartKey(new Date());
      const shares = new Map<string, number>();
      if (payDayWeights.length > 0) {
        const daysInMonth = new Date(y, mo, 0).getDate();
        let totalWeight = 0;
        const byWeek = new Map<string, number>();
        for (const { day, weight } of payDayWeights) {
          if (!Number.isFinite(weight) || weight <= 0) continue;
          const d = Math.min(day, daysInMonth);
          let wk = weekStartKey(new Date(y, mo - 1, d));
          if (wk < nowWk) wk = nowWk;
          byWeek.set(wk, (byWeek.get(wk) || 0) + weight);
          totalWeight += weight;
        }
        if (totalWeight > 0) {
          for (const [wk, w] of Array.from(byWeek.entries())) {
            shares.set(wk, amt * (w / totalWeight));
          }
        }
      }
      if (shares.size === 0) {
        let wk = weekStartKey(monthStart);
        if (wk < nowWk) wk = nowWk;
        shares.set(wk, amt);
      }
      for (const [wk, share] of Array.from(shares.entries())) {
        const pStart = new Date(`${wk}T00:00:00`);
        if (!periodMap.has(wk)) periodMap.set(wk, emptyPeriod(pStart));
        const period = periodMap.get(wk)!;
        period.excelInByCategory["Expected AR Collections"] =
          (period.excelInByCategory["Expected AR Collections"] || 0) + share;
      }
    }
  }

  const sortedPeriods = Array.from(periodMap.entries())
    .filter(([, period]) => showBeyond2026 || period.periodStart.getFullYear() <= 2026)
    .sort((a, b) => a[1].periodStart.getTime() - b[1].periodStart.getTime());

  const round = (v: number) => parseFloat(v.toFixed(2));
  let runningBalance = startingBalance;
  let runningMustPay = startingBalance;

  return sortedPeriods.map(([, period]) => {
    const excelIn = Object.values(period.excelInByCategory).reduce((s, v) => s + v, 0);
    const excelOut = Object.values(period.excelOutByCategory).reduce((s, v) => s + v, 0);
    const totalIn = period.arIn + period.manualIn + excelIn;
    const totalOut = period.apOut + period.manualOut + excelOut;
    const net = totalIn - totalOut;
    const beginningBalance = runningBalance;
    runningBalance += net;
    const mustPayOut = period.mustPayOut;
    runningMustPay += totalIn - mustPayOut;
    const apByCategory: Record<string, number> = {};
    for (const [cat, a] of Object.entries(period.apByCategory)) apByCategory[cat] = round(a);
    const manualByCategory: Record<string, number> = {};
    for (const [cat, a] of Object.entries(period.manualByCategory)) manualByCategory[cat] = round(a);
    const manualInByCategory: Record<string, number> = {};
    for (const [cat, a] of Object.entries(period.manualInByCategory)) manualInByCategory[cat] = round(a);
    const excelInByCategory: Record<string, number> = {};
    for (const [cat, a] of Object.entries(period.excelInByCategory)) excelInByCategory[cat] = round(a);
    const excelOutByCategory: Record<string, number> = {};
    for (const [cat, a] of Object.entries(period.excelOutByCategory)) excelOutByCategory[cat] = round(a);
    return {
      periodStart: period.periodStart,
      periodLabel: isMonthly ? format(period.periodStart, "MMM yyyy") : format(period.periodStart, "MMM dd"),
      beginningBalance: round(beginningBalance),
      arIn: round(period.arIn),
      apOut: round(period.apOut),
      manualOut: round(period.manualOut),
      manualIn: round(period.manualIn),
      totalIn: round(totalIn),
      totalOut: round(totalOut),
      apByCategory,
      manualByCategory,
      manualInByCategory,
      apIdsByCategory: period.apIdsByCategory,
      apAmountsById: period.apAmountsById,
      arIds: period.arIds,
      excelIn: round(excelIn),
      excelOut: round(excelOut),
      excelInByCategory,
      excelOutByCategory,
      net: round(net),
      endingBalance: round(runningBalance),
      mustPayOut: round(mustPayOut),
      mustPayItems: period.mustPayItems,
      otherOut: round(totalOut - mustPayOut),
      endingMustPayBalance: round(runningMustPay),
    };
  });
}

// ---------------------------------------------------------------------------
// sumForecastPeriods — convenience helper for tests
// ---------------------------------------------------------------------------

export type ForecastTotals = {
  arIn: number;
  apOut: number;
  manualIn: number;
  manualOut: number;
  excelIn: number;
  excelOut: number;
  totalIn: number;
  totalOut: number;
  net: number;
  startingBalance: number;
};

/** Aggregate all period results into a single totals object. */
export function sumForecastPeriods(
  periods: PeriodResult[],
  startingBalance: number,
): ForecastTotals {
  let arIn = 0, apOut = 0, manualIn = 0, manualOut = 0, excelIn = 0, excelOut = 0;
  for (const p of periods) {
    arIn += p.arIn;
    apOut += p.apOut;
    manualIn += p.manualIn;
    manualOut += p.manualOut;
    excelIn += p.excelIn;
    excelOut += p.excelOut;
  }
  const r = (v: number) => Math.round(v * 100) / 100;
  const totalIn = r(arIn + manualIn + excelIn);
  const totalOut = r(apOut + manualOut + excelOut);
  return {
    arIn: r(arIn), apOut: r(apOut), manualIn: r(manualIn), manualOut: r(manualOut),
    excelIn: r(excelIn), excelOut: r(excelOut),
    totalIn, totalOut, net: r(totalIn - totalOut),
    startingBalance,
  };
}

// ---------------------------------------------------------------------------
// filterDataByEntity — used by callers to pre-scope source arrays
// ---------------------------------------------------------------------------

export interface FilteredForecastData {
  apAging: ApAging[];
  arAging: Array<ArAging & { projectedCollectionDate: Date }>;
  manualOutflows: ManualOutflow[];
  monthlyForecasts: MonthlyForecast[];
  creditCards: CreditCard[];
  creditCardPayments: CreditCardPayment[];
  startingBalance: number;
}

export function filterDataByEntity(opts: {
  entityFilter: EntityFilter;
  defaultEntityId: number;
  apAging: ApAging[];
  arAging: Array<ArAging & { projectedCollectionDate: Date }>;
  arCustomerEntityMap: Map<string, number>;
  /** Publication -> entity mapping. Takes precedence over the customer mapping. */
  arPubEntityMap?: Map<string, number>;
  manualOutflows: ManualOutflow[];
  monthlyForecasts: MonthlyForecast[];
  bankBalances: BankBalance[];
  creditCards: CreditCard[];
  creditCardPayments: CreditCardPayment[];
}): FilteredForecastData {
  const { entityFilter, defaultEntityId } = opts;
  const match = (id: number | null | undefined) =>
    entityMatchesFilter(id, entityFilter, defaultEntityId);

  const apAging = opts.apAging.filter(ap => match(ap.entityId));
  const arAging = opts.arAging.filter(ar => {
    const entityId =
      (ar.pubs != null && opts.arPubEntityMap ? opts.arPubEntityMap.get(normalizeKey(ar.pubs)) : undefined)
      ?? opts.arCustomerEntityMap.get(normalizeKey(ar.customerName))
      ?? null;
    return match(entityId);
  });
  const manualOutflows = opts.manualOutflows.filter(
    m => match(m.entityId) || (m.transferToEntityId != null && match(m.transferToEntityId)),
  );
  const monthlyForecasts = opts.monthlyForecasts.filter(f => match(f.entityId));
  const creditCards = opts.creditCards.filter(c => match(c.entityId));
  const cardIdSet = new Set(creditCards.map(c => c.id));
  const creditCardPayments =
    entityFilter === "all"
      ? opts.creditCardPayments
      : opts.creditCardPayments.filter(p => cardIdSet.has(p.creditCardId));
  const startingBalance = opts.bankBalances
    .filter(b => match(b.entityId))
    .reduce((s, b) => s + (Number(b.amount) || 0), 0);

  return { apAging, arAging, manualOutflows, monthlyForecasts, creditCards, creditCardPayments, startingBalance };
}

// ---------------------------------------------------------------------------
// Forecast input preprocessing helpers
//
// Pure mirrors of the Forecast.tsx useMemo preprocessing so other consumers
// (e.g. the Analytics live forecast hook) derive the exact same engine inputs.
// ---------------------------------------------------------------------------

export interface CustomerHistoryLike {
  customerName: string;
  companyId: string | null;
  avgDaysToPay: number;
}

/**
 * Project each AR invoice's expected collection date from the customer's
 * uploaded average days-to-pay (matched by company id first, then name;
 * missing customers default to net 30).
 */
export function projectArCollectionDates<T extends ArAging>(
  arRows: T[],
  customerHistory: CustomerHistoryLike[],
): Array<T & { projectedCollectionDate: Date; avgDaysToPay: number }> {
  const byCompanyId = new Map<string, number>();
  const byName = new Map<string, number>();
  for (const ch of customerHistory) {
    const cid = ch.companyId?.trim().toLowerCase();
    if (cid) byCompanyId.set(cid, ch.avgDaysToPay);
    byName.set(normalizeKey(ch.customerName), ch.avgDaysToPay);
  }
  return arRows.map(ar => {
    const cid = ar.companyId?.trim().toLowerCase();
    const avgDaysToPay =
      (cid ? byCompanyId.get(cid) : undefined) ??
      byName.get(normalizeKey(ar.customerName)) ??
      30;
    const projectedCollectionDate = addDays(parseLocalDate(ar.invoiceDate), avgDaysToPay);
    return { ...ar, projectedCollectionDate, avgDaysToPay };
  });
}

/**
 * Dollar-weighted profile of WHERE in a month customers' payments land
 * (avg days-to-pay mod 30), each customer weighted by their open AR.
 * Used to spread Expected AR Collections across a month's weeks.
 */
export function buildPayDayWeights(
  customerHistory: CustomerHistoryLike[],
  arRows: Pick<ArAging, "companyId" | "customerName" | "amount">[],
): Array<{ day: number; weight: number }> {
  if (customerHistory.length === 0) return [];
  const arByCompanyId = new Map<string, number>();
  const arByName = new Map<string, number>();
  for (const ar of arRows) {
    const amt = Number(ar.amount) || 0;
    if (amt <= 0) continue;
    const cid = ar.companyId?.trim().toLowerCase();
    if (cid) arByCompanyId.set(cid, (arByCompanyId.get(cid) || 0) + amt);
    const nk = normalizeKey(ar.customerName);
    arByName.set(nk, (arByName.get(nk) || 0) + amt);
  }
  return customerHistory.map(ch => {
    const raw = ((ch.avgDaysToPay % 30) + 30) % 30;
    const day = raw === 0 ? 30 : raw;
    const cid = ch.companyId?.trim().toLowerCase();
    const weight =
      (cid ? arByCompanyId.get(cid) : undefined) ??
      arByName.get(normalizeKey(ch.customerName)) ??
      1; // customers without current open AR still count, just lightly
    return { day, weight };
  });
}

/**
 * Expected AR collections by "YYYY-MM" month: each billing month's amount is
 * spread across future months by the saved collection percentages (offset 0 =
 * the billing month itself); past collection months fold into the current one.
 */
export function buildBillingCollectionsByMonth(
  expectedBillings: Array<{ month: string; amount: string | number }>,
  collectionRates: Array<{ monthOffset: number; percent: string | number }>,
  now: Date = new Date(),
): Map<string, number> {
  const map = new Map<string, number>();
  if (expectedBillings.length === 0 || collectionRates.length === 0) return map;
  const currentKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  for (const b of expectedBillings) {
    const m = (b.month || "").match(/^(\d{4})-(\d{2})$/);
    if (!m) continue;
    const amount = Number(b.amount);
    if (!(amount > 0)) continue;
    for (const r of collectionRates) {
      const pct = Number(r.percent);
      if (!(pct > 0)) continue;
      const d = new Date(+m[1], +m[2] - 1 + r.monthOffset, 1);
      let key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      if (key < currentKey) key = currentKey;
      map.set(key, (map.get(key) || 0) + (amount * pct) / 100);
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Available credit (credit cards + lines of credit)
//
// Unused credit is borrowing capacity only — it never changes canonical cash
// or forecast inflows. These helpers produce a per-period availability
// timeline shared by the Available Credit page and the Cash Forecast's
// read-only subsection so both always agree.
// ---------------------------------------------------------------------------

/** "YYYY-MM" month key or Sunday week-start "YYYY-MM-DD" key for a date. */
export function periodKeyForDate(d: Date, mode: "weekly" | "monthly"): string {
  if (mode === "weekly") return weekStartKey(d);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export interface ComputeAvailableCreditInput {
  mode: "weekly" | "monthly";
  /** Ordered ascending period keys ("YYYY-MM-DD" Sunday weeks or "YYYY-MM" months). */
  periodKeys: string[];
  /** Entity-filtered credit cards. */
  cards: Array<{ id: number; creditLimit: string | number; currentBalance: string | number }>;
  /**
   * Unpaid AP bills assigned to a card, with their effective pay date
   * (overridePayDate || dueDate). Bills already paid must be excluded by the
   * caller (their charge is reflected in the card's current balance).
   */
  charges: Array<{ creditCardId: number | null; amount: string | number; date: string }>;
  /** Scheduled card paydowns; paid ones are skipped (already in currentBalance). */
  payments: Array<{ creditCardId: number; amount: string | number; payDate: string; paid?: boolean | null }>;
  /** Entity-filtered lines of credit. */
  locs: Array<{ id: number; creditLimit: string | number }>;
  /** All draw/repayment entries for those LOCs. */
  locEntries: Array<{ locId: number; amount: string | number; date: string; type: string }>;
  now?: Date;
}

export interface AvailableCreditPeriod {
  key: string;
  /** Sum over cards of (limit − projected balance); balance clamped at ≥ 0. */
  cardAvailable: number;
  /** Sum over LOCs of (limit − drawn to date); drawn clamped at ≥ 0. */
  locAvailable: number;
  totalAvailable: number;
}

/**
 * Per-period available credit. Activity dated before the first period folds
 * into the first period (mirroring the card limit timeline); activity after
 * the last period is ignored. Card projected balances are clamped at ≥ 0 per
 * period and carried forward, matching creditCardSummary / timelineData in
 * Forecast.tsx.
 */
export function computeAvailableCreditPeriods(
  input: ComputeAvailableCreditInput,
): AvailableCreditPeriod[] {
  const { mode, periodKeys, cards, charges, payments, locs, locEntries } = input;
  if (periodKeys.length === 0) return [];
  const firstKey = periodKeys[0];
  const lastKey = periodKeys[periodKeys.length - 1];
  const clampKey = (k: string) => (k < firstKey ? firstKey : k);
  const keyFor = (dateStr: string) => clampKey(periodKeyForDate(parseLocalDate(dateStr), mode));

  // Per card: key -> net change (charges − unpaid paydowns).
  const cardDeltas = new Map<number, Map<string, { charges: number; payments: number }>>();
  const bucket = (cardId: number, key: string) => {
    if (!cardDeltas.has(cardId)) cardDeltas.set(cardId, new Map());
    const m = cardDeltas.get(cardId)!;
    if (!m.has(key)) m.set(key, { charges: 0, payments: 0 });
    return m.get(key)!;
  };
  for (const c of charges) {
    if (c.creditCardId == null) continue;
    const key = keyFor(c.date);
    if (key > lastKey) continue;
    bucket(c.creditCardId, key).charges += Number(c.amount) || 0;
  }
  for (const p of payments) {
    if (p.paid) continue;
    const key = keyFor(p.payDate);
    if (key > lastKey) continue;
    bucket(p.creditCardId, key).payments += Number(p.amount) || 0;
  }

  // Per LOC: key -> net drawn change (draws − repayments).
  const locDeltas = new Map<number, Map<string, number>>();
  for (const e of locEntries) {
    const key = keyFor(e.date);
    if (key > lastKey) continue;
    if (!locDeltas.has(e.locId)) locDeltas.set(e.locId, new Map());
    const m = locDeltas.get(e.locId)!;
    const signed = (Number(e.amount) || 0) * (e.type === "repayment" ? -1 : 1);
    m.set(key, (m.get(key) || 0) + signed);
  }

  const cardBalances = new Map<number, number>(
    cards.map(c => [c.id, Number(c.currentBalance) || 0]),
  );
  const locDrawn = new Map<number, number>(locs.map(l => [l.id, 0]));

  return periodKeys.map(key => {
    let cardAvailable = 0;
    for (const card of cards) {
      const d = cardDeltas.get(card.id)?.get(key);
      const prev = cardBalances.get(card.id) || 0;
      const ending = Math.max(0, prev + (d?.charges || 0) - (d?.payments || 0));
      cardBalances.set(card.id, ending);
      cardAvailable += (Number(card.creditLimit) || 0) - ending;
    }
    let locAvailable = 0;
    for (const loc of locs) {
      const delta = locDeltas.get(loc.id)?.get(key) || 0;
      const drawn = Math.max(0, (locDrawn.get(loc.id) || 0) + delta);
      locDrawn.set(loc.id, drawn);
      locAvailable += (Number(loc.creditLimit) || 0) - drawn;
    }
    return { key, cardAvailable, locAvailable, totalAvailable: cardAvailable + locAvailable };
  });
}

/**
 * Group typed forecast rows by Sunday week-start key (stored in `month`),
 * ignoring stale legacy "YYYY-MM" rows.
 */
export function groupTypedForecastsByWeek<T extends Pick<MonthlyForecast, "month">>(
  rows: T[],
): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const f of rows) {
    if (!isWeekKey(f.month)) continue;
    if (!m.has(f.month)) m.set(f.month, []);
    m.get(f.month)!.push(f);
  }
  return m;
}
