/**
 * Unit tests for the shared available-credit engine
 * (computeAvailableCreditPeriods / periodKeyForDate in shared/forecast-engine.ts).
 *
 * Covers: card availability math, period boundaries (past activity folding
 * into the first period, activity beyond the horizon ignored), paid vs unpaid
 * scheduled paydowns, AP charges consuming card credit, LOC draw/repayment
 * activity, entity roll-ups (filtering inputs with entityMatchesFilter), and
 * the combined "ending balance including credit" invariant that unused credit
 * is additive borrowing capacity — never a change to cash itself.
 */

import { describe, it, expect } from "vitest";
import {
  computeAvailableCreditPeriods,
  periodKeyForDate,
  entityMatchesFilter,
  weekStartKey,
} from "../shared/forecast-engine";

// Build ordered period keys walking forward from a fixed date.
function monthKeys(start: Date, n: number): string[] {
  return Array.from({ length: n }, (_, i) =>
    periodKeyForDate(new Date(start.getFullYear(), start.getMonth() + i, 1), "monthly"),
  );
}
function weekKeys(start: Date, n: number): string[] {
  const first = weekStartKey(start);
  const [y, m, d] = first.split("-").map(Number);
  return Array.from({ length: n }, (_, i) =>
    weekStartKey(new Date(y, m - 1, d + i * 7)),
  );
}

const NOW = new Date(2026, 8, 1); // Sep 1, 2026

describe("periodKeyForDate", () => {
  it("produces YYYY-MM month keys and Sunday week keys", () => {
    expect(periodKeyForDate(NOW, "monthly")).toBe("2026-09");
    // Sep 1 2026 is a Tuesday; its week starts Sunday Aug 30.
    expect(periodKeyForDate(NOW, "weekly")).toBe("2026-08-30");
  });
});

describe("card available credit", () => {
  const card = { id: 1, creditLimit: "10000", currentBalance: "2000" };

  it("starts from current balance and stays flat with no activity", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 3),
      cards: [card],
      charges: [],
      payments: [],
      locs: [],
      locEntries: [],
    });
    expect(out).toHaveLength(3);
    for (const p of out) {
      expect(p.cardAvailable).toBe(8000);
      expect(p.totalAvailable).toBe(8000);
    }
  });

  it("AP charges consume credit in their effective-date period and carry forward", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 3),
      cards: [card],
      charges: [{ creditCardId: 1, amount: "3000", date: "2026-10-15" }],
      payments: [],
      locs: [],
      locEntries: [],
    });
    expect(out[0].cardAvailable).toBe(8000);
    expect(out[1].cardAvailable).toBe(5000); // Oct: 10000 - (2000+3000)
    expect(out[2].cardAvailable).toBe(5000); // carried forward
  });

  it("unpaid scheduled paydowns restore credit; paid ones are skipped", () => {
    const base = {
      mode: "monthly" as const,
      periodKeys: monthKeys(NOW, 2),
      cards: [card],
      charges: [],
      locs: [],
      locEntries: [],
    };
    const unpaid = computeAvailableCreditPeriods({
      ...base,
      payments: [{ creditCardId: 1, amount: "1500", payDate: "2026-09-20", paid: false }],
    });
    expect(unpaid[0].cardAvailable).toBe(9500); // balance 2000-1500=500

    // A paid paydown is already reflected in currentBalance — must not double-count.
    const paid = computeAvailableCreditPeriods({
      ...base,
      payments: [{ creditCardId: 1, amount: "1500", payDate: "2026-09-20", paid: true }],
    });
    expect(paid[0].cardAvailable).toBe(8000);
  });

  it("card balance clamps at zero when paydowns exceed the balance", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 2),
      cards: [card],
      charges: [],
      payments: [{ creditCardId: 1, amount: "99999", payDate: "2026-09-05", paid: false }],
      locs: [],
      locEntries: [],
    });
    expect(out[0].cardAvailable).toBe(10000); // balance clamped to 0
  });

  it("over-limit charges produce negative available (not clamped)", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 1),
      cards: [card],
      charges: [{ creditCardId: 1, amount: "20000", date: "2026-09-10" }],
      payments: [],
      locs: [],
      locEntries: [],
    });
    expect(out[0].cardAvailable).toBe(-12000);
  });

  it("charges not assigned to a card (creditCardId null) are ignored", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 1),
      cards: [card],
      charges: [{ creditCardId: null, amount: "5000", date: "2026-09-10" }],
      payments: [],
      locs: [],
      locEntries: [],
    });
    expect(out[0].cardAvailable).toBe(8000);
  });
});

describe("period boundaries", () => {
  const card = { id: 1, creditLimit: "10000", currentBalance: "0" };

  it("past-dated activity folds into the first period", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 2),
      cards: [card],
      charges: [{ creditCardId: 1, amount: "1000", date: "2025-01-01" }],
      payments: [],
      locs: [],
      locEntries: [],
    });
    expect(out[0].cardAvailable).toBe(9000);
  });

  it("activity beyond the last period is ignored", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 2),
      cards: [card],
      charges: [{ creditCardId: 1, amount: "1000", date: "2027-06-01" }],
      payments: [],
      locs: [],
      locEntries: [],
    });
    expect(out[1].cardAvailable).toBe(10000);
  });

  it("weekly mode buckets by Sunday week start", () => {
    const keys = weekKeys(NOW, 3); // 2026-08-30, 2026-09-06, 2026-09-13
    const out = computeAvailableCreditPeriods({
      mode: "weekly",
      periodKeys: keys,
      cards: [card],
      charges: [{ creditCardId: 1, amount: "500", date: "2026-09-08" }], // Tue of week 2
      payments: [],
      locs: [],
      locEntries: [],
    });
    expect(out[0].cardAvailable).toBe(10000);
    expect(out[1].cardAvailable).toBe(9500);
    expect(out[2].cardAvailable).toBe(9500);
  });

  it("returns empty array for empty periodKeys", () => {
    expect(
      computeAvailableCreditPeriods({
        mode: "monthly",
        periodKeys: [],
        cards: [card],
        charges: [],
        payments: [],
        locs: [],
        locEntries: [],
      }),
    ).toEqual([]);
  });
});

describe("line of credit activity", () => {
  const loc = { id: 7, creditLimit: "50000" };

  it("draws reduce and repayments restore availability by date", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 3),
      cards: [],
      charges: [],
      payments: [],
      locs: [loc],
      locEntries: [
        { locId: 7, amount: "20000", date: "2026-09-10", type: "draw" },
        { locId: 7, amount: "5000", date: "2026-10-02", type: "repayment" },
      ],
    });
    expect(out[0].locAvailable).toBe(30000);
    expect(out[1].locAvailable).toBe(35000);
    expect(out[2].locAvailable).toBe(35000);
  });

  it("drawn amount clamps at zero when repayments exceed draws", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 1),
      cards: [],
      charges: [],
      payments: [],
      locs: [loc],
      locEntries: [{ locId: 7, amount: "9999", date: "2026-09-01", type: "repayment" }],
    });
    expect(out[0].locAvailable).toBe(50000);
  });

  it("entries for other facilities are ignored", () => {
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 1),
      cards: [],
      charges: [],
      payments: [],
      locs: [loc],
      locEntries: [{ locId: 99, amount: "10000", date: "2026-09-01", type: "draw" }],
    });
    expect(out[0].locAvailable).toBe(50000);
  });
});

describe("entity roll-ups", () => {
  const DEFAULT_ENTITY = 1;
  const cards = [
    { id: 1, entityId: null, creditLimit: "10000", currentBalance: "1000" }, // default entity
    { id: 2, entityId: 2, creditLimit: "20000", currentBalance: "5000" },
  ];
  const locs = [
    { id: 7, entityId: null, creditLimit: "50000" },
    { id: 8, entityId: 2, creditLimit: "30000" },
  ];

  function availabilityFor(filter: "all" | number) {
    const fCards = cards.filter(c => entityMatchesFilter(c.entityId, filter, DEFAULT_ENTITY));
    const fLocs = locs.filter(l => entityMatchesFilter(l.entityId, filter, DEFAULT_ENTITY));
    return computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 1),
      cards: fCards,
      charges: [],
      payments: [],
      locs: fLocs,
      locEntries: [],
    })[0];
  }

  it("per-entity availability sums to the all-entities roll-up", () => {
    const all = availabilityFor("all");
    const e1 = availabilityFor(1);
    const e2 = availabilityFor(2);
    expect(e1.totalAvailable + e2.totalAvailable).toBe(all.totalAvailable);
    expect(all.cardAvailable).toBe(9000 + 15000);
    expect(all.locAvailable).toBe(50000 + 30000);
  });

  it("entity filter scopes facilities correctly (null resolves to default)", () => {
    const e1 = availabilityFor(1);
    expect(e1.cardAvailable).toBe(9000);
    expect(e1.locAvailable).toBe(50000);
  });
});

describe("combined liquidity", () => {
  it("ending balance including credit = ending cash + total available, and cash is untouched", () => {
    const endingCash = [12000, -3000];
    const out = computeAvailableCreditPeriods({
      mode: "monthly",
      periodKeys: monthKeys(NOW, 2),
      cards: [{ id: 1, creditLimit: "10000", currentBalance: "4000" }],
      charges: [],
      payments: [],
      locs: [{ id: 7, creditLimit: "5000" }],
      locEntries: [{ locId: 7, amount: "1000", date: "2026-09-03", type: "draw" }],
    });
    // Unused credit never mutates cash — the combined figure is purely additive.
    const combined = out.map((p, i) => endingCash[i] + p.totalAvailable);
    expect(out[0].totalAvailable).toBe(6000 + 4000);
    expect(combined[0]).toBe(12000 + 10000);
    expect(combined[1]).toBe(-3000 + 10000);
  });
});
