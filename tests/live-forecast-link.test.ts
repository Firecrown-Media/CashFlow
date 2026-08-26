/**
 * Regression coverage for the Analytics "Cash vs Forecast" ↔ Cash Forecast
 * link: the shared preprocessing helpers plus the weekly period output that
 * Analytics consumes (Sunday week buckets, category maps, totals, entity
 * scoping, and latest-value behavior).
 */
import { describe, expect, it } from "vitest";
import {
  projectArCollectionDates,
  buildPayDayWeights,
  buildBillingCollectionsByMonth,
  groupTypedForecastsByWeek,
  buildForecastEvents,
  computeForecastPeriods,
  filterDataByEntity,
  weekStartKey,
} from "@shared/forecast-engine";

const emptyLookups = {
  paidSet: new Set<string>(),
  partialMap: new Map<string, number>(),
  uncollectableSet: new Set<string>(),
  mustPaySet: new Set<string>(),
  mustPayCategorySet: new Set<string>(),
  installmentsByInvoice: new Map<string, any[]>(),
};

const ar = (over: Partial<any> = {}): any => ({
  id: 1,
  customerName: "Acme",
  companyId: "C1",
  invoiceNumber: "INV-1",
  invoiceDate: "2030-01-01",
  amount: "1000",
  pubs: null,
  inCollections: false,
  writtenOff: false,
  entityId: 1,
  ...over,
});

describe("projectArCollectionDates", () => {
  it("uses company-id match first, then name, then defaults to net 30", () => {
    const history = [
      { customerName: "Acme Corp", companyId: "c1", avgDaysToPay: 45 },
      { customerName: "Beta", companyId: null, avgDaysToPay: 10 },
    ];
    const rows = projectArCollectionDates(
      [
        ar({ id: 1, customerName: "Acme", companyId: "C1" }),
        ar({ id: 2, customerName: "beta", companyId: null }),
        ar({ id: 3, customerName: "Unknown", companyId: null }),
      ],
      history,
    );
    expect(rows[0].avgDaysToPay).toBe(45);
    expect(rows[1].avgDaysToPay).toBe(10);
    expect(rows[2].avgDaysToPay).toBe(30);
    expect(rows[0].projectedCollectionDate).toEqual(new Date(2030, 1, 15)); // Jan 1 + 45d
  });
});

describe("buildPayDayWeights", () => {
  it("weights each customer's pay day by their open AR", () => {
    const weights = buildPayDayWeights(
      [
        { customerName: "Acme", companyId: "c1", avgDaysToPay: 40 }, // day 10
        { customerName: "NoAr", companyId: null, avgDaysToPay: 60 }, // day 30 (mod 30 → 30)
      ],
      [ar({ companyId: "C1", amount: "5000" })],
    );
    expect(weights).toEqual([
      { day: 10, weight: 5000 },
      { day: 30, weight: 1 },
    ]);
  });
});

describe("buildBillingCollectionsByMonth", () => {
  it("spreads billings by rate offsets and folds past months into current", () => {
    const now = new Date(2030, 5, 15); // June 2030
    const map = buildBillingCollectionsByMonth(
      [{ month: "2030-05", amount: "1000" }],
      [
        { monthOffset: 0, percent: "40" }, // May → folds into June
        { monthOffset: 1, percent: "60" }, // June
      ],
      now,
    );
    expect(map.get("2030-06")).toBeCloseTo(1000);
  });
});

describe("groupTypedForecastsByWeek", () => {
  it("groups by Sunday week key and ignores legacy YYYY-MM rows", () => {
    const rows = [
      { month: "2030-09-01", label: "Payroll", amount: "-100" }, // Sunday
      { month: "2030-09-01", label: "Subs", amount: "50" },
      { month: "2030-09", label: "Legacy", amount: "1" },
    ] as any[];
    const m = groupTypedForecastsByWeek(rows);
    expect(m.size).toBe(1);
    expect(m.get("2030-09-01")).toHaveLength(2);
  });
});

describe("weekly periods consumed by Analytics", () => {
  it("buckets events into Sunday-start weeks with category maps and totals", () => {
    // 2030-09-04 is a Wednesday → Sunday week start 2030-09-01.
    const events = buildForecastEvents({
      apAging: [{
        id: 7, vendorName: "Vendor A", invoiceNumber: "B1", amount: "200",
        dueDate: "2030-09-04", overridePayDate: null, category: "Rent",
        creditCardId: null, entityId: 1,
      } as any],
      arWithProjectedDates: projectArCollectionDates(
        [ar({ invoiceDate: "2030-08-05" })], // +30 → 2030-09-04
        [],
      ),
      manualOutflows: [],
      creditCardPayments: [],
      entityFilter: "all",
      defaultEntityId: 1,
      ...emptyLookups,
    });
    const periods = computeForecastPeriods({
      events,
      excelByWeek: groupTypedForecastsByWeek([
        { month: "2030-09-01", label: "Subscription Revenue", amount: "500" },
        { month: "2030-09-01", label: "Payroll", amount: "-300" },
      ] as any[]),
      billingCollectionsByMonth: new Map(),
      startingBalance: 0,
      mustPayLabelSet: new Set(),
      mustPayCategorySet: new Set(),
      payDayWeights: [],
      mode: "weekly",
      showBeyond2026: true,
    });
    const wk = periods.find(p => weekStartKey(p.periodStart) === "2030-09-01")!;
    expect(wk).toBeDefined();
    expect(wk.periodStart.getDay()).toBe(0); // Sunday
    expect(wk.arIn).toBe(1000);
    expect(wk.apByCategory["Rent"]).toBe(200);
    expect(wk.excelInByCategory["Subscription Revenue"]).toBe(500);
    expect(wk.excelOutByCategory["Payroll"]).toBe(300);
    expect(wk.totalIn).toBe(1500);
    expect(wk.totalOut).toBe(500);
    expect(wk.net).toBe(1000);
  });

  it("reflects the latest data (no snapshots): changing an input changes the same week", () => {
    const mk = (amount: string) =>
      computeForecastPeriods({
        events: buildForecastEvents({
          apAging: [{
            id: 1, vendorName: "V", invoiceNumber: "I", amount,
            dueDate: "2030-09-04", overridePayDate: null, category: "Rent",
            creditCardId: null, entityId: 1,
          } as any],
          arWithProjectedDates: [], manualOutflows: [], creditCardPayments: [],
          entityFilter: "all", defaultEntityId: 1, ...emptyLookups,
        }),
        excelByWeek: new Map(), billingCollectionsByMonth: new Map(),
        startingBalance: 0, mustPayLabelSet: new Set(), mustPayCategorySet: new Set(),
        payDayWeights: [], mode: "weekly", showBeyond2026: true,
      })[0];
    expect(mk("100").totalOut).toBe(100);
    expect(mk("250").totalOut).toBe(250);
  });

  it("excludes 2027+ events when showBeyond2026 is false (matches the Forecast tab default)", () => {
    const events = buildForecastEvents({
      apAging: [
        { id: 1, vendorName: "V", invoiceNumber: "1", amount: "100", dueDate: "2026-09-04", overridePayDate: null, category: "Rent", creditCardId: null, entityId: 1 } as any,
        { id: 2, vendorName: "V", invoiceNumber: "2", amount: "999", dueDate: "2027-03-01", overridePayDate: null, category: "Rent", creditCardId: null, entityId: 1 } as any,
      ],
      arWithProjectedDates: [], manualOutflows: [], creditCardPayments: [],
      entityFilter: "all", defaultEntityId: 1, ...emptyLookups,
    });
    const base = {
      events, excelByWeek: new Map(), billingCollectionsByMonth: new Map(),
      startingBalance: 0, mustPayLabelSet: new Set<string>(), mustPayCategorySet: new Set<string>(),
      payDayWeights: [], mode: "weekly" as const,
    };
    const hidden = computeForecastPeriods({ ...base, showBeyond2026: false });
    const shown = computeForecastPeriods({ ...base, showBeyond2026: true });
    expect(hidden.reduce((s, p) => s + p.totalOut, 0)).toBe(100);
    expect(shown.reduce((s, p) => s + p.totalOut, 0)).toBe(1099);
  });

  it("weekStartKey maps Saturday and Sunday boundary dates to the right weeks", () => {
    expect(weekStartKey(new Date(2030, 8, 7))).toBe("2030-09-01");  // Saturday → same week
    expect(weekStartKey(new Date(2030, 8, 8))).toBe("2030-09-08");  // next Sunday → next week
    expect(weekStartKey(new Date(2030, 8, 1))).toBe("2030-09-01");  // Sunday itself
  });

  it("entity scoping via filterDataByEntity flows through to weekly totals", () => {
    const scoped = filterDataByEntity({
      entityFilter: 2,
      defaultEntityId: 1,
      apAging: [
        { id: 1, vendorName: "A", invoiceNumber: "1", amount: "100", dueDate: "2030-09-04", overridePayDate: null, category: "Rent", creditCardId: null, entityId: 1 } as any,
        { id: 2, vendorName: "B", invoiceNumber: "2", amount: "70", dueDate: "2030-09-04", overridePayDate: null, category: "Rent", creditCardId: null, entityId: 2 } as any,
      ],
      arAging: [],
      arCustomerEntityMap: new Map(),
      manualOutflows: [],
      monthlyForecasts: [],
      bankBalances: [],
      creditCards: [],
      creditCardPayments: [],
    });
    const periods = computeForecastPeriods({
      events: buildForecastEvents({
        apAging: scoped.apAging, arWithProjectedDates: [], manualOutflows: [],
        creditCardPayments: [], entityFilter: 2, defaultEntityId: 1, ...emptyLookups,
      }),
      excelByWeek: new Map(), billingCollectionsByMonth: new Map(),
      startingBalance: 0, mustPayLabelSet: new Set(), mustPayCategorySet: new Set(),
      payDayWeights: [], mode: "weekly", showBeyond2026: true,
    });
    expect(periods[0].totalOut).toBe(70);
  });
});
