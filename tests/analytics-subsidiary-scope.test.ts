/**
 * Regression coverage for Analytics subsidiary scoping: every transaction-backed
 * chart filters through matchesSubsidiaryFilter, and Forecast vs Actual resolves
 * its forecast entity scope from the selected subsidiary by normalized name.
 *
 * Fixtures mirror production: a Firecrown Media Inc subsidiary plus a Montague
 * Jetson LLC subsidiary, each with their own transactions, verifying clean
 * Montague-only and Firecrown-only views.
 */
import { describe, expect, it } from "vitest";
import {
  matchesSubsidiaryFilter,
  normalizeCompanyName,
  resolveEntityFilterForSubsidiary,
  computeCvpYtdNetCash,
  computeMonthlyCashFlows,
} from "@shared/analytics-scope";

const FIRECROWN_SUB = { id: 1, name: "Firecrown Media Inc" };
const MONTAGUE_SUB = { id: 2, name: "Montague Jetson LLC" };
const ANTEATER_SUB = { id: 3, name: "Anteater SPE" };
const subsidiaries = [FIRECROWN_SUB, MONTAGUE_SUB, ANTEATER_SUB];

const entities = [
  { id: 1, name: "Firecrown Media Inc" },
  { id: 2, name: "Montague Jetson LLC" },
  { id: 5, name: "Anteater SPE, LLC" },
];

type Txn = { id: number; subsidiaryId: number | null; amount: string };
const transactions: Txn[] = [
  { id: 1, subsidiaryId: FIRECROWN_SUB.id, amount: "100" },
  { id: 2, subsidiaryId: FIRECROWN_SUB.id, amount: "-50" },
  { id: 3, subsidiaryId: MONTAGUE_SUB.id, amount: "200" },
  { id: 4, subsidiaryId: MONTAGUE_SUB.id, amount: "-75" },
  { id: 5, subsidiaryId: null, amount: "10" },
];

const filterTxns = (filter: string) =>
  transactions.filter((t) => matchesSubsidiaryFilter(t.subsidiaryId, filter));

describe("matchesSubsidiaryFilter", () => {
  it("'all' passes every transaction, including unassigned ones", () => {
    expect(filterTxns("all").map((t) => t.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("Montague-only view shows only Montague transactions", () => {
    const ids = filterTxns(String(MONTAGUE_SUB.id)).map((t) => t.id);
    expect(ids).toEqual([3, 4]);
  });

  it("Firecrown-only view shows only Firecrown transactions (no Montague leakage)", () => {
    const ids = filterTxns(String(FIRECROWN_SUB.id)).map((t) => t.id);
    expect(ids).toEqual([1, 2]);
    // And totals differ between scopes, proving the views are disjoint.
    const sum = (txns: Txn[]) => txns.reduce((s, t) => s + Number(t.amount), 0);
    expect(sum(filterTxns(String(FIRECROWN_SUB.id)))).toBe(50);
    expect(sum(filterTxns(String(MONTAGUE_SUB.id)))).toBe(125);
  });

  it("a multi-select includes every selected subsidiary without leakage", () => {
    expect(filterTxns(`${MONTAGUE_SUB.id},${FIRECROWN_SUB.id}`).map((t) => t.id)).toEqual([1, 2, 3, 4]);
  });

  it("'none' matches only transactions without a subsidiary", () => {
    expect(filterTxns("none").map((t) => t.id)).toEqual([5]);
  });

  it("treats null and undefined subsidiaryId the same", () => {
    expect(matchesSubsidiaryFilter(undefined, "none")).toBe(true);
    expect(matchesSubsidiaryFilter(undefined, "1")).toBe(false);
  });
});

describe("normalizeCompanyName", () => {
  it("drops legal suffixes and punctuation", () => {
    expect(normalizeCompanyName("Montague Jetson LLC")).toBe("montague jetson");
    expect(normalizeCompanyName("Anteater SPE, LLC")).toBe("anteater spe");
    expect(normalizeCompanyName("Firecrown Media Inc")).toBe("firecrown media");
  });
});

describe("resolveEntityFilterForSubsidiary", () => {
  it("'all' keeps the all-entities forecast scope", () => {
    expect(resolveEntityFilterForSubsidiary("all", subsidiaries, entities)).toBe("all");
  });

  it("maps Montague subsidiary to the Montague entity", () => {
    expect(resolveEntityFilterForSubsidiary(String(MONTAGUE_SUB.id), subsidiaries, entities)).toBe(2);
  });

  it("maps Firecrown subsidiary to the Firecrown entity", () => {
    expect(resolveEntityFilterForSubsidiary(String(FIRECROWN_SUB.id), subsidiaries, entities)).toBe(1);
  });

  it("maps multiple subsidiaries to their matching forecast entities", () => {
    expect(resolveEntityFilterForSubsidiary(
      `${MONTAGUE_SUB.id},${FIRECROWN_SUB.id}`,
      subsidiaries,
      entities,
    )).toEqual([2, 1]);
  });

  it("matches despite differing legal suffixes ('Anteater SPE' vs 'Anteater SPE, LLC')", () => {
    expect(resolveEntityFilterForSubsidiary(String(ANTEATER_SUB.id), subsidiaries, entities)).toBe(5);
  });

  it("returns null for 'none', unknown subsidiaries, or no name match", () => {
    expect(resolveEntityFilterForSubsidiary("none", subsidiaries, entities)).toBeNull();
    expect(resolveEntityFilterForSubsidiary("999", subsidiaries, entities)).toBeNull();
    expect(
      resolveEntityFilterForSubsidiary("1", [{ id: 1, name: "Unrelated Holdings" }], entities),
    ).toBeNull();
  });

  it("returns null when multiple entities share the normalized name", () => {
    const dupes = [...entities, { id: 9, name: "Montague Jetson, Inc" }];
    expect(resolveEntityFilterForSubsidiary(String(MONTAGUE_SUB.id), subsidiaries, dupes)).toBeNull();
  });
});

// ── Cash vs P&L aggregates (YTD totals + monthly variance cash side) ──

const cvpTxns = [
  // Firecrown: Jan +1000, Feb -400
  { date: "2026-01-15T00:00:00Z", amount: "1000", categoryId: 10, subsidiaryId: FIRECROWN_SUB.id },
  { date: "2026-02-10T00:00:00Z", amount: "-400", categoryId: 11, subsidiaryId: FIRECROWN_SUB.id },
  // Montague: Jan +300, Feb -100
  { date: "2026-01-20T00:00:00Z", amount: "300", categoryId: 10, subsidiaryId: MONTAGUE_SUB.id },
  { date: "2026-02-05T00:00:00Z", amount: "-100", categoryId: 11, subsidiaryId: MONTAGUE_SUB.id },
  // Excluded category, uncategorized, LOC draw, prior year, beyond throughMonth
  { date: "2026-01-05T00:00:00Z", amount: "999", categoryId: 99, subsidiaryId: MONTAGUE_SUB.id },
  { date: "2026-01-06T00:00:00Z", amount: "50", categoryId: null, subsidiaryId: MONTAGUE_SUB.id },
  { date: "2026-01-07T00:00:00Z", amount: "77", categoryId: 42, subsidiaryId: MONTAGUE_SUB.id },
  { date: "2025-12-31T00:00:00Z", amount: "5000", categoryId: 10, subsidiaryId: MONTAGUE_SUB.id },
  { date: "2026-03-01T00:00:00Z", amount: "5000", categoryId: 10, subsidiaryId: MONTAGUE_SUB.id },
];

const cvpOpts = (filter: string) => ({
  subsidiaryFilter: filter,
  excludedCategoryIds: new Set([99]),
  isExcludedTxn: (t: { categoryId: number | null }) => t.categoryId === 42, // stands in for LOC draws
});

describe("computeCvpYtdNetCash (Cash vs P&L YTD totals)", () => {
  it("all subsidiaries: nets every eligible transaction through the selected month", () => {
    expect(computeCvpYtdNetCash(cvpTxns, "2026-02", cvpOpts("all"))).toBe(1000 - 400 + 300 - 100);
  });

  it("Montague-only: YTD net cash excludes Firecrown activity", () => {
    expect(computeCvpYtdNetCash(cvpTxns, "2026-02", cvpOpts(String(MONTAGUE_SUB.id)))).toBe(200);
  });

  it("Firecrown-only: YTD net cash excludes Montague activity", () => {
    expect(computeCvpYtdNetCash(cvpTxns, "2026-02", cvpOpts(String(FIRECROWN_SUB.id)))).toBe(600);
  });
});

describe("computeMonthlyCashFlows (Cash vs P&L variance by month)", () => {
  it("Montague-only: monthly cash in/out contain only Montague amounts", () => {
    const { cashIn, cashOut } = computeMonthlyCashFlows(cvpTxns, cvpOpts(String(MONTAGUE_SUB.id)));
    expect(cashIn.get("2026-01")).toBe(300);
    expect(cashOut.get("2026-02")).toBe(100);
    expect(cashIn.get("2026-02")).toBeUndefined();
  });

  it("Firecrown-only: monthly cash in/out contain only Firecrown amounts", () => {
    const { cashIn, cashOut } = computeMonthlyCashFlows(cvpTxns, cvpOpts(String(FIRECROWN_SUB.id)));
    expect(cashIn.get("2026-01")).toBe(1000);
    expect(cashOut.get("2026-02")).toBe(400);
  });

  it("all subsidiaries: months sum both subsidiaries", () => {
    const { cashIn, cashOut } = computeMonthlyCashFlows(cvpTxns, cvpOpts("all"));
    expect(cashIn.get("2026-01")).toBe(1300);
    expect(cashOut.get("2026-02")).toBe(500);
  });
});
