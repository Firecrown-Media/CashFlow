/**
 * Live weekly Cash Forecast, shared outside the Forecast page.
 *
 * Read-only hook that fetches the same source data the Cash Forecast tab uses
 * and runs it through the shared forecast engine (buildForecastEvents +
 * computeForecastPeriods) so consumers like Analytics' Cash vs Forecast report
 * always show the latest live forecast — no manual weekly entry, no snapshots.
 *
 * All derivation is delegated to shared/forecast-engine.ts helpers so the
 * numbers match the Forecast tab exactly for the same entity scope.
 */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  buildForecastEvents,
  computeForecastPeriods,
  filterDataByEntity,
  projectArCollectionDates,
  buildPayDayWeights,
  buildBillingCollectionsByMonth,
  groupTypedForecastsByWeek,
  normalizeKey,
  type EntityFilter,
  type PeriodResult,
} from "@shared/forecast-engine";
import type {
  ApAging,
  ArAging,
  ManualOutflow,
  MonthlyForecast,
  BankBalance,
  CreditCard,
  CreditCardPayment,
  ApInstallment,
  ApPaidBill,
  ApPartialPayment,
  ApMustPayBill,
  MustPayLabel,
  MustPayCategory,
  ArCustomerHistory,
  ArUncollectableCustomer,
  ArCustomerEntity,
  ArPubEntity,
  ExpectedBilling,
  BillingCollectionRate,
  Entity,
} from "@shared/schema";

export interface LiveWeeklyForecast {
  /** All weekly forecast periods, Sunday week-start, ascending. */
  periods: PeriodResult[];
  /** Period lookup by Sunday week-start key "YYYY-MM-DD". */
  periodByWeek: Map<string, PeriodResult>;
  isLoading: boolean;
}

/**
 * Compute the live weekly Cash Forecast for an entity scope ("all" = every
 * entity, matching the Forecast tab's default roll-up view).
 */
export function useLiveWeeklyForecast(entityFilter: EntityFilter = "all"): LiveWeeklyForecast {
  const entities = useQuery<Entity[]>({ queryKey: ["/api/entities"] });
  const arCustomerEntities = useQuery<ArCustomerEntity[]>({ queryKey: ["/api/ar-customer-entities"] });
  const arPubEntities = useQuery<ArPubEntity[]>({ queryKey: ["/api/ar-pub-entities"] });
  const bankBalances = useQuery<BankBalance[]>({ queryKey: ["/api/bank-balances"] });
  const creditCards = useQuery<CreditCard[]>({ queryKey: ["/api/credit-cards"] });
  const apAging = useQuery<ApAging[]>({ queryKey: ["/api/ap-aging"] });
  const arAging = useQuery<ArAging[]>({ queryKey: ["/api/ar-aging"] });
  const customerHistory = useQuery<ArCustomerHistory[]>({ queryKey: ["/api/ar-customer-history"] });
  const uncollectable = useQuery<ArUncollectableCustomer[]>({ queryKey: ["/api/ar-uncollectable"] });
  const paidBills = useQuery<ApPaidBill[]>({ queryKey: ["/api/ap-paid"] });
  const partialPayments = useQuery<ApPartialPayment[]>({ queryKey: ["/api/ap-partial"] });
  const mustPayBills = useQuery<ApMustPayBill[]>({ queryKey: ["/api/ap-must-pay"] });
  const mustPayLabels = useQuery<MustPayLabel[]>({ queryKey: ["/api/must-pay-labels"] });
  const mustPayCategories = useQuery<MustPayCategory[]>({ queryKey: ["/api/must-pay-categories"] });
  const manualOutflows = useQuery<ManualOutflow[]>({ queryKey: ["/api/manual-outflows"] });
  const monthlyForecasts = useQuery<MonthlyForecast[]>({ queryKey: ["/api/monthly-forecasts"] });
  const apInstallments = useQuery<ApInstallment[]>({ queryKey: ["/api/ap-installments"] });
  const expectedBillings = useQuery<ExpectedBilling[]>({ queryKey: ["/api/expected-billings"] });
  const collectionRates = useQuery<BillingCollectionRate[]>({ queryKey: ["/api/collection-rates"] });
  const creditCardPayments = useQuery<CreditCardPayment[]>({ queryKey: ["/api/credit-card-payments"] });

  const queries = [
    entities, arCustomerEntities, arPubEntities, bankBalances, creditCards,
    apAging, arAging, customerHistory, uncollectable, paidBills, partialPayments,
    mustPayBills, mustPayLabels, mustPayCategories, manualOutflows,
    monthlyForecasts, apInstallments, expectedBillings, collectionRates,
    creditCardPayments,
  ];
  const isLoading = queries.some(q => q.isLoading);

  const periods = useMemo<PeriodResult[]>(() => {
    if (isLoading) return [];
    const entityRows = entities.data ?? [];
    const defaultEntityId = entityRows.find(e => e.isDefault)?.id ?? entityRows[0]?.id ?? 0;

    const arCustomerEntityMap = new Map<string, number>();
    (arCustomerEntities.data ?? []).forEach(r => arCustomerEntityMap.set(normalizeKey(r.customerName), r.entityId));
    const arPubEntityMap = new Map<string, number>();
    (arPubEntities.data ?? []).forEach(r => arPubEntityMap.set(normalizeKey(r.pubName), r.entityId));

    // Project AR collection dates BEFORE entity filtering (mirrors Forecast.tsx
    // ordering; projection is per-row so order does not change results).
    const arProjected = projectArCollectionDates(arAging.data ?? [], customerHistory.data ?? []);

    const scoped = filterDataByEntity({
      entityFilter,
      defaultEntityId,
      apAging: apAging.data ?? [],
      arAging: arProjected,
      arCustomerEntityMap,
      arPubEntityMap,
      manualOutflows: manualOutflows.data ?? [],
      monthlyForecasts: monthlyForecasts.data ?? [],
      bankBalances: bankBalances.data ?? [],
      creditCards: creditCards.data ?? [],
      creditCardPayments: creditCardPayments.data ?? [],
    });

    const paidSet = new Set((paidBills.data ?? []).map(p => `${normalizeKey(p.vendorName)}||${p.invoiceNumber.trim()}`));
    const partialMap = new Map<string, number>();
    (partialPayments.data ?? []).forEach(p =>
      partialMap.set(`${normalizeKey(p.vendorName)}||${p.invoiceNumber.trim()}`, Number(p.amountPaid) || 0),
    );
    const uncollectableSet = new Set((uncollectable.data ?? []).map(c => normalizeKey(c.customerName)));
    const mustPaySet = new Set((mustPayBills.data ?? []).map(p => `${normalizeKey(p.vendorName)}||${p.invoiceNumber.trim()}`));
    const mustPayLabelSet = new Set((mustPayLabels.data ?? []).map(l => normalizeKey(l.label)));
    const mustPayCategorySet = new Set((mustPayCategories.data ?? []).map(c => normalizeKey(c.categoryName)));
    const installmentsByInvoice = new Map<string, ApInstallment[]>();
    (apInstallments.data ?? []).forEach(inst => {
      const key = `${normalizeKey(inst.vendorName)}||${inst.invoiceNumber.trim()}`;
      const arr = installmentsByInvoice.get(key) || [];
      arr.push(inst);
      installmentsByInvoice.set(key, arr);
    });

    const events = buildForecastEvents({
      apAging: scoped.apAging,
      arWithProjectedDates: scoped.arAging,
      manualOutflows: scoped.manualOutflows,
      creditCardPayments: scoped.creditCardPayments,
      entityFilter,
      defaultEntityId,
      paidSet,
      partialMap,
      uncollectableSet,
      mustPaySet,
      mustPayCategorySet,
      installmentsByInvoice,
    });

    // Entity-scoped expected billings (collection rates are global).
    const scopedBillings = (expectedBillings.data ?? []).filter(b => {
      if (entityFilter === "all") return true;
      const resolved = b.entityId == null || b.entityId === 0 ? defaultEntityId : b.entityId;
      return Array.isArray(entityFilter) ? entityFilter.includes(resolved) : resolved === entityFilter;
    });

    return computeForecastPeriods({
      events,
      excelByWeek: groupTypedForecastsByWeek(scoped.monthlyForecasts),
      billingCollectionsByMonth: buildBillingCollectionsByMonth(scopedBillings, collectionRates.data ?? []),
      startingBalance: scoped.startingBalance,
      mustPayLabelSet,
      mustPayCategorySet,
      payDayWeights: buildPayDayWeights(customerHistory.data ?? [], scoped.arAging),
      mode: "weekly",
      // Match the Cash Forecast tab's default weekly view, which hides 2027+
      // events unless the user toggles "show beyond 2026".
      showBeyond2026: false,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, entityFilter, ...queries.map(q => q.data)]);

  const periodByWeek = useMemo(() => {
    const m = new Map<string, PeriodResult>();
    for (const p of periods) {
      const y = p.periodStart.getFullYear();
      const mo = String(p.periodStart.getMonth() + 1).padStart(2, "0");
      const d = String(p.periodStart.getDate()).padStart(2, "0");
      m.set(`${y}-${mo}-${d}`, p);
    }
    return m;
  }, [periods]);

  return { periods, periodByWeek, isLoading };
}
