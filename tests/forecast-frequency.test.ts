import { describe, expect, it } from "vitest";
import { buildForecastEvents } from "@shared/forecast-engine";

const emptyLookups = {
  paidSet: new Set<string>(),
  partialMap: new Map<string, number>(),
  uncollectableSet: new Set<string>(),
  mustPaySet: new Set<string>(),
  mustPayCategorySet: new Set<string>(),
  installmentsByInvoice: new Map<string, any[]>(),
};

describe("manual forecast frequencies", () => {
  it("schedules exactly two anchored dates per full calendar month", () => {
    const events = buildForecastEvents({
      apAging: [],
      arWithProjectedDates: [],
      manualOutflows: [{
        id: 1,
        name: "Twice monthly payroll",
        amount: "100",
        direction: "outflow",
        category: "Payroll",
        frequency: "twice_monthly",
        mustPay: false,
        startDate: new Date("2030-08-26"),
        endDate: new Date("2030-10-31"),
        entityId: 1,
        transferToEntityId: null,
        createdAt: new Date("2030-01-01"),
      }],
      creditCardPayments: [],
      entityFilter: 1,
      defaultEntityId: 1,
      ...emptyLookups,
    });

    expect(events.map((event) => event.date.toISOString().slice(0, 10))).toEqual([
      "2030-08-26",
      "2030-09-10",
      "2030-09-26",
      "2030-10-10",
      "2030-10-26",
    ]);
  });
});