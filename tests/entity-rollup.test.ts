/**
 * Integration test: per-entity forecast roll-up invariant
 *
 * Core invariant: the sum of each entity's forecast totals equals the
 * "All entities" roll-up. Intercompany transfers must net to zero in the
 * roll-up. Both directions of that invariant are tested by calling the
 * EXACT same shared forecast engine functions that Forecast.tsx uses
 * (filterDataByEntity → buildForecastEvents → computeForecastPeriods →
 * sumForecastPeriods), with "all", entA, and entB entity filters, then
 * asserting totals add up.
 *
 * This is an integration test: it seeds real rows in the shared database,
 * exercises the actual production computation path, and cleans up all
 * inserted rows in afterAll.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { addDays } from "date-fns";
import { storage } from "../server/storage";
import { pool, db } from "../server/db";
import {
  entities,
  apAging,
  arAging,
  arCustomerEntities,
  arPubEntities,
  manualOutflows,
  monthlyForecasts,
  bankBalance,
  creditCards,
  creditCardPayments,
} from "@shared/schema";
import { eq, inArray } from "drizzle-orm";
import {
  normalizeKey,
  filterDataByEntity,
  buildForecastEvents,
  computeForecastPeriods,
  sumForecastPeriods,
  type ForecastTotals,
  type EntityFilter,
} from "@shared/forecast-engine";
import type { ArAging } from "@shared/schema";

// ---------------------------------------------------------------------------
// Isolation: all rows get a unique TAG so cleanup is safe
// ---------------------------------------------------------------------------
const TAG = `T${Date.now()}`;
function eName(s: string) { return `${TAG}_${s}`; }

const created = {
  entityIds: [] as number[],
  apIds: [] as number[],
  arIds: [] as number[],
  manualIds: [] as number[],
  cardIds: [] as number[],
  cardPaymentIds: [] as number[],
};

// ---------------------------------------------------------------------------
// Entities seeded in beforeAll
// ---------------------------------------------------------------------------
let entA: number;
let entB: number;
let defaultEntityId: number;

// ---------------------------------------------------------------------------
// Test amounts (distinct so any mixing is obvious)
// ---------------------------------------------------------------------------
const AP_A = 3000;    // AP bill owned by entity A
const AP_B = 1500;    // AP bill owned by entity B
const AR_A = 5000;    // AR invoice belonging to entity A's customer
const AR_B = 2000;    // AR invoice belonging to entity B's customer
const BAL_A = 10000;  // bank balance for entity A
const BAL_B = 4000;   // bank balance for entity B
const CARD_LIMIT_A = 8000;
const CARD_LIMIT_B = 3000;
const CARD_PAYMENT_A = 600;  // scheduled card paydown for entity A's card
const MANUAL_IN_A = 700;     // manual inflow owned by entity A
const MANUAL_OUT_B = 900;    // manual outflow owned by entity B
const TRANSFER_AMOUNT = 1200; // entity A → entity B intercompany transfer
const TYPED_A = 4000;         // typed forecast inflow for entity A
const TYPED_B = -800;         // typed forecast outflow for entity B (negative = outflow)
const WEEK = "2026-10-04";    // a Sunday (valid week key)

// Customer names for AR→entity mapping
const CUST_A = eName("CustA");
const CUST_B = eName("CustB");

// Publication override: an invoice of CUST_B (entity B) whose publication is
// mapped to entity A must land in entity A's totals.
const PUB_X = eName("PubX");
const AR_PUB_OVERRIDE = 1100;

// ---------------------------------------------------------------------------
// Empty lookup sets (no paid bills, no installments, no must-pay)
// ---------------------------------------------------------------------------
const EMPTY_LOOKUPS = {
  paidSet: new Set<string>(),
  partialMap: new Map<string, number>(),
  uncollectableSet: new Set<string>(),
  mustPaySet: new Set<string>(),
  mustPayCategorySet: new Set<string>(),
  installmentsByInvoice: new Map<string, any[]>(),
};

// ---------------------------------------------------------------------------
// computeTotals: the production computation path, parameterised by entity view
// ---------------------------------------------------------------------------
// Mirrors how Forecast.tsx works:
//   filterDataByEntity → buildForecastEvents → computeForecastPeriods → sumForecastPeriods
//
// An optional `scope` callback lets individual tests pre-filter the raw DB
// arrays to isolate specific rows (for exact-equality assertions).

type RawData = Awaited<ReturnType<typeof loadAllRaw>>;

async function loadAllRaw() {
  const [allAp, allAr, allManual, allForecasts, allBalances, allCards, allCardPayments, allMappings, allPubMappings] =
    await Promise.all([
      storage.getApAging(),
      storage.getArAging(),
      storage.getManualOutflows(),
      storage.getMonthlyForecasts(),
      storage.getBankBalances(),
      storage.getCreditCards(),
      storage.getCreditCardPayments(),
      storage.getArCustomerEntities(),
      storage.getArPubEntities(),
    ]);

  const arCustomerEntityMap = new Map<string, number>(
    allMappings.map((r) => [normalizeKey(r.customerName), r.entityId]),
  );
  const arPubEntityMap = new Map<string, number>(
    allPubMappings.map((r) => [normalizeKey(r.pubName), r.entityId]),
  );
  const arWithDates = allAr.map((ar) => ({
    ...ar,
    projectedCollectionDate: addDays(new Date(ar.invoiceDate), 30),
  }));

  return { allAp, allAr: arWithDates, allManual, allForecasts, allBalances, allCards, allCardPayments, arCustomerEntityMap, arPubEntityMap };
}

function computeTotalsFromRaw(
  raw: RawData,
  entityFilter: EntityFilter,
  scope?: (raw: RawData) => RawData,
): ForecastTotals {
  const r = scope ? scope(raw) : raw;

  // Step 1: entity-filter all data arrays (mirrors Forecast.tsx creditCardsData, apAgingData useMemos)
  const filtered = filterDataByEntity({
    entityFilter,
    defaultEntityId,
    apAging: r.allAp,
    arAging: r.allAr,
    arCustomerEntityMap: r.arCustomerEntityMap,
    arPubEntityMap: r.arPubEntityMap,
    manualOutflows: r.allManual,
    monthlyForecasts: r.allForecasts,
    bankBalances: r.allBalances,
    creditCards: r.allCards,
    creditCardPayments: r.allCardPayments,
  });

  // Step 2: build excelByWeek from entity-filtered typed forecasts
  // (mirrors Forecast.tsx excelByWeek useMemo)
  const excelByWeek = new Map<string, Array<{ month: string; label: string; amount: string }>>();
  for (const f of filtered.monthlyForecasts) {
    if (!excelByWeek.has(f.month)) excelByWeek.set(f.month, []);
    excelByWeek.get(f.month)!.push({ month: f.month, label: f.label, amount: f.amount });
  }

  // Step 3: build forecast events (mirrors Forecast.tsx forecastEvents useMemo)
  const events = buildForecastEvents({
    apAging: filtered.apAging,
    arWithProjectedDates: filtered.arAging,
    manualOutflows: filtered.manualOutflows,
    creditCardPayments: filtered.creditCardPayments,
    entityFilter,
    defaultEntityId,
    ...EMPTY_LOOKUPS,
  });

  // Step 4: compute period-by-period forecast (mirrors Forecast.tsx computeForecast call)
  const periods = computeForecastPeriods({
    events,
    excelByWeek,
    billingCollectionsByMonth: new Map(),
    startingBalance: filtered.startingBalance,
    mustPayLabelSet: new Set(),
    mustPayCategorySet: new Set(),
    payDayWeights: [],
    mode: "monthly",
    showBeyond2026: true,
    vendorKey: "",
  });

  // Step 5: aggregate into totals (used by tests to assert roll-up invariants)
  return sumForecastPeriods(periods, filtered.startingBalance);
}

async function allThreeViews(scope?: (raw: RawData) => RawData) {
  const raw = await loadAllRaw();
  return {
    rollup: computeTotalsFromRaw(raw, "all", scope),
    forA:   computeTotalsFromRaw(raw, entA, scope),
    forB:   computeTotalsFromRaw(raw, entB, scope),
    raw,
  };
}

// ---------------------------------------------------------------------------
// Seed everything in one beforeAll
// ---------------------------------------------------------------------------
beforeAll(async () => {
  await storage.ensureDefaultEntity();
  const existing = await storage.getEntities();
  defaultEntityId = (existing.find((e) => e.isDefault) ?? existing[0])?.id ?? 0;

  const a = await storage.createEntity({ name: eName("A"), active: true, sortOrder: 99 });
  const b = await storage.createEntity({ name: eName("B"), active: true, sortOrder: 100 });
  entA = a.id;
  entB = b.id;
  created.entityIds.push(entA, entB);

  const now = new Date("2026-09-01");
  const future = new Date("2026-12-31");

  // AP bills
  const apBatch = await storage.createApAgingBatch([
    { entityId: entA, vendorName: eName("VendorA"), invoiceNumber: "INV-A1", invoiceDate: now, dueDate: future, amount: String(AP_A) },
    { entityId: entB, vendorName: eName("VendorB"), invoiceNumber: "INV-B1", invoiceDate: now, dueDate: future, amount: String(AP_B) },
  ]);
  apBatch.forEach((r) => created.apIds.push(r.id));

  // AR rows + customer→entity mappings
  const arBatch = await storage.createArAgingBatch([
    { customerName: CUST_A, invoiceNumber: "AR-A1", invoiceDate: now, dueDate: future, amount: String(AR_A), daysPastDue: 0, status: "open" },
    { customerName: CUST_B, invoiceNumber: "AR-B1", invoiceDate: now, dueDate: future, amount: String(AR_B), daysPastDue: 0, status: "open" },
  ]);
  arBatch.forEach((r) => created.arIds.push(r.id));
  await storage.upsertArCustomerEntity(CUST_A, entA);
  await storage.upsertArCustomerEntity(CUST_B, entB);

  // AR row whose CUSTOMER maps to B but whose PUBLICATION maps to A — the
  // publication override must win, so this belongs to entity A.
  const pubBatch = await storage.createArAgingBatch([
    { customerName: CUST_B, invoiceNumber: "AR-PUB1", invoiceDate: now, dueDate: future, amount: String(AR_PUB_OVERRIDE), daysPastDue: 0, status: "open", pubs: PUB_X },
  ]);
  pubBatch.forEach((r) => created.arIds.push(r.id));
  // Write with different case/whitespace than stored to prove key canonicalization.
  await storage.upsertArPubEntity(`  ${PUB_X.toUpperCase()} `, entA);

  // Bank balances
  await storage.upsertBankBalance(String(BAL_A), entA);
  await storage.upsertBankBalance(String(BAL_B), entB);

  // Credit cards
  const cardA = await storage.createCreditCard({ name: eName("CardA"), creditLimit: String(CARD_LIMIT_A), entityId: entA });
  const cardB = await storage.createCreditCard({ name: eName("CardB"), creditLimit: String(CARD_LIMIT_B), entityId: entB });
  created.cardIds.push(cardA.id, cardB.id);

  // Scheduled card paydown for entity A's card
  const cpA = await storage.createCreditCardPayment({
    creditCardId: cardA.id,
    payDate: new Date("2026-11-15"),
    amount: String(CARD_PAYMENT_A),
    paid: false,
  });
  created.cardPaymentIds.push(cpA.id);

  // Manual inflow for entity A
  const mInA = await storage.createManualOutflow({
    name: eName("ManualInA"), amount: String(MANUAL_IN_A), direction: "inflow",
    frequency: "once", startDate: new Date("2026-11-01"), entityId: entA,
  });
  created.manualIds.push(mInA.id);

  // Manual outflow for entity B
  const mOutB = await storage.createManualOutflow({
    name: eName("ManualOutB"), amount: String(MANUAL_OUT_B), direction: "outflow",
    frequency: "once", startDate: new Date("2026-11-01"), entityId: entB,
  });
  created.manualIds.push(mOutB.id);

  // Intercompany transfer: entity A → entity B
  const mXfer = await storage.createManualOutflow({
    name: eName("ICT"), amount: String(TRANSFER_AMOUNT), direction: "outflow",
    frequency: "once", startDate: new Date("2026-11-15"),
    entityId: entA, transferToEntityId: entB,
  });
  created.manualIds.push(mXfer.id);

  // Typed forecasts
  await storage.replaceMonthlyForecasts(
    [{ month: WEEK, label: eName("Revenue"), amount: String(TYPED_A), entityId: entA }],
    entA,
  );
  await storage.replaceMonthlyForecasts(
    [{ month: WEEK, label: eName("Expense"), amount: String(TYPED_B), entityId: entB }],
    entB,
  );
});

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------
afterAll(async () => {
  if (created.cardPaymentIds.length)
    await db.delete(creditCardPayments).where(inArray(creditCardPayments.id, created.cardPaymentIds));
  if (created.cardIds.length)
    await db.delete(creditCards).where(inArray(creditCards.id, created.cardIds));
  if (created.manualIds.length)
    await db.delete(manualOutflows).where(inArray(manualOutflows.id, created.manualIds));
  if (created.apIds.length)
    await db.delete(apAging).where(inArray(apAging.id, created.apIds));
  if (created.arIds.length)
    await db.delete(arAging).where(inArray(arAging.id, created.arIds));
  if (created.entityIds.length) {
    await db.delete(arCustomerEntities).where(inArray(arCustomerEntities.entityId, created.entityIds));
    await db.delete(arPubEntities).where(inArray(arPubEntities.entityId, created.entityIds));
    await db.delete(monthlyForecasts).where(inArray(monthlyForecasts.entityId, created.entityIds));
    await db.delete(bankBalance).where(inArray(bankBalance.entityId, created.entityIds));
    await db.delete(entities).where(inArray(entities.id, created.entityIds));
  }
  await pool.end();
});

// ---------------------------------------------------------------------------
// Scope helper: keep only the rows seeded by this test run to enable
// exact-equality assertions without noise from other DB data.
// ---------------------------------------------------------------------------
function scopeToTestEntities(raw: RawData): RawData {
  return {
    ...raw,
    allAp:       raw.allAp.filter((r) => created.apIds.includes(r.id)),
    allAr:       raw.allAr.filter((r) => created.arIds.includes(r.id)),
    allManual:   raw.allManual.filter((r) => created.manualIds.includes(r.id)),
    allCards:    raw.allCards.filter((r) => created.cardIds.includes(r.id)),
    allCardPayments: raw.allCardPayments.filter((r) => created.cardPaymentIds.includes(r.id)),
    allForecasts: raw.allForecasts.filter(
      (r) => [entA, entB].includes(r.entityId) && r.month === WEEK,
    ),
    allBalances: raw.allBalances.filter((b) => [entA, entB].includes(b.entityId)),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("entity forecast roll-up invariant", () => {

  // ─────────────────────────────────────────────────────────────────────────
  // 1. Bank balances
  // ─────────────────────────────────────────────────────────────────────────
  describe("bank balances", () => {
    it("entity A starting balance = BAL_A (isolated)", async () => {
      const { forA } = await allThreeViews(scopeToTestEntities);
      expect(forA.startingBalance).toBe(BAL_A);
    });

    it("entity B starting balance = BAL_B (isolated)", async () => {
      const { forB } = await allThreeViews(scopeToTestEntities);
      expect(forB.startingBalance).toBe(BAL_B);
    });

    it("isolated roll-up starting balance = BAL_A + BAL_B", async () => {
      const { rollup } = await allThreeViews(scopeToTestEntities);
      expect(rollup.startingBalance).toBe(BAL_A + BAL_B);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 2. AP outflows
  // ─────────────────────────────────────────────────────────────────────────
  describe("AP outflows", () => {
    it("isolated: entity A AP = AP_A, entity B AP = AP_B", async () => {
      const { forA, forB } = await allThreeViews(scopeToTestEntities);
      expect(forA.apOut).toBe(AP_A);
      expect(forB.apOut).toBe(AP_B);
    });

    it("isolated: roll-up AP out = AP_A + AP_B", async () => {
      const { rollup } = await allThreeViews(scopeToTestEntities);
      expect(rollup.apOut).toBe(AP_A + AP_B);
    });

    it("entity A does not see entity B's AP bill", async () => {
      const { forA } = await allThreeViews(scopeToTestEntities);
      expect(forA.apOut).toBeLessThan(AP_A + AP_B);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 3. AR inflows (via customer→entity mapping)
  // ─────────────────────────────────────────────────────────────────────────
  describe("AR inflows", () => {
    it("isolated: entity A AR = AR_A + pub-override row, entity B AR = AR_B", async () => {
      const { forA, forB } = await allThreeViews(scopeToTestEntities);
      // The AR-PUB1 invoice belongs to CUST_B (mapped to B) but its
      // publication is mapped to A — the publication override must win.
      expect(forA.arIn).toBe(AR_A + AR_PUB_OVERRIDE);
      expect(forB.arIn).toBe(AR_B);
    });

    it("isolated: roll-up AR in = AR_A + AR_B + AR_PUB_OVERRIDE", async () => {
      const { rollup } = await allThreeViews(scopeToTestEntities);
      expect(rollup.arIn).toBe(AR_A + AR_B + AR_PUB_OVERRIDE);
    });

    it("entity A does not see entity B's AR invoice", async () => {
      const { forA } = await allThreeViews(scopeToTestEntities);
      expect(forA.arIn).toBeLessThan(AR_A + AR_B + AR_PUB_OVERRIDE);
    });

    it("pub mapping written with case/whitespace variants still resolves (canonicalized key)", async () => {
      const pubs = await storage.getArPubEntities();
      const matches = pubs.filter(p => normalizeKey(p.pubName) === normalizeKey(PUB_X));
      expect(matches).toHaveLength(1);
      expect(matches[0].entityId).toBe(entA);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 4. Manual items (non-transfer)
  // ─────────────────────────────────────────────────────────────────────────
  describe("manual inflows and outflows", () => {
    it("isolated: entity A sees MANUAL_IN_A inflow only (not entity B's outflow)", async () => {
      // In isolated scope: entity A has MANUAL_IN_A inflow + TRANSFER_AMOUNT outflow.
      const { forA } = await allThreeViews(scopeToTestEntities);
      expect(forA.manualIn).toBe(MANUAL_IN_A);
      // manualOut for A = TRANSFER_AMOUNT (its outflow leg of the intercompany transfer)
      //                 + CARD_PAYMENT_A (scheduled card paydown, also lands in manualOut)
      expect(forA.manualOut).toBe(TRANSFER_AMOUNT + CARD_PAYMENT_A);
    });

    it("isolated: entity B sees MANUAL_OUT_B outflow and TRANSFER_AMOUNT inflow", async () => {
      const { forB } = await allThreeViews(scopeToTestEntities);
      expect(forB.manualOut).toBe(MANUAL_OUT_B);
      expect(forB.manualIn).toBe(TRANSFER_AMOUNT);
    });

    it("isolated: roll-up manual in = entity A + entity B (transfer inflow counted once)", async () => {
      const { rollup, forA, forB } = await allThreeViews(scopeToTestEntities);
      expect(rollup.manualIn).toBe(forA.manualIn + forB.manualIn);
    });

    it("isolated: roll-up manual out = entity A + entity B", async () => {
      const { rollup, forA, forB } = await allThreeViews(scopeToTestEntities);
      expect(rollup.manualOut).toBe(forA.manualOut + forB.manualOut);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 5. Intercompany transfer nets to zero in the roll-up
  // ─────────────────────────────────────────────────────────────────────────
  describe("intercompany transfer", () => {
    it("transfer outflow appears in entity A, inflow in entity B (isolated)", async () => {
      const { forA, forB } = await allThreeViews((raw) => ({
        ...raw,
        allAp: [], allAr: [], allForecasts: [], allBalances: [], allCards: [], allCardPayments: [],
        allManual: raw.allManual.filter(
          (m) => m.transferToEntityId != null && m.name === eName("ICT"),
        ),
      }));
      expect(forA.manualOut).toBe(TRANSFER_AMOUNT);
      expect(forA.manualIn).toBe(0);
      expect(forB.manualIn).toBe(TRANSFER_AMOUNT);
      expect(forB.manualOut).toBe(0);
    });

    it("roll-up: both transfer legs appear and net to zero (isolated)", async () => {
      const { rollup } = await allThreeViews((raw) => ({
        ...raw,
        allAp: [], allAr: [], allForecasts: [], allBalances: [], allCards: [], allCardPayments: [],
        allManual: raw.allManual.filter(
          (m) => m.transferToEntityId != null && m.name === eName("ICT"),
        ),
      }));
      expect(rollup.manualOut).toBe(TRANSFER_AMOUNT);
      expect(rollup.manualIn).toBe(TRANSFER_AMOUNT);
      expect(rollup.net).toBe(0);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 6. Credit card paydowns
  // ─────────────────────────────────────────────────────────────────────────
  describe("credit card paydowns", () => {
    it("entity A sees its card paydown; entity B does not (isolated)", async () => {
      const scope = (raw: RawData): RawData => ({
        ...raw,
        allAp: [], allAr: [], allManual: [], allForecasts: [], allBalances: [],
        allCards: raw.allCards.filter((c) => created.cardIds.includes(c.id)),
        allCardPayments: raw.allCardPayments.filter((p) => created.cardPaymentIds.includes(p.id)),
      });
      const { forA, forB } = await allThreeViews(scope);
      expect(forA.manualOut).toBe(CARD_PAYMENT_A);
      expect(forB.manualOut).toBe(0);
    });

    it("isolated: roll-up card paydowns = entity A + entity B", async () => {
      const scope = (raw: RawData): RawData => ({
        ...raw,
        allAp: [], allAr: [], allManual: [], allForecasts: [], allBalances: [],
        allCards: raw.allCards.filter((c) => created.cardIds.includes(c.id)),
        allCardPayments: raw.allCardPayments.filter((p) => created.cardPaymentIds.includes(p.id)),
      });
      const { rollup, forA, forB } = await allThreeViews(scope);
      expect(rollup.manualOut).toBe(forA.manualOut + forB.manualOut);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 7. Typed forecasts (grid / monthly_forecasts)
  // ─────────────────────────────────────────────────────────────────────────
  describe("typed forecasts", () => {
    it("isolated: entity A sees TYPED_A inflow only (not entity B's outflow)", async () => {
      const scope = (raw: RawData): RawData => ({
        ...raw, allAp: [], allAr: [], allManual: [], allBalances: [], allCards: [], allCardPayments: [],
        allForecasts: raw.allForecasts.filter(
          (f) => [entA, entB].includes(f.entityId) && f.month === WEEK,
        ),
      });
      const { forA } = await allThreeViews(scope);
      expect(forA.excelIn).toBe(TYPED_A);
      expect(forA.excelOut).toBe(0);
    });

    it("isolated: entity B sees TYPED_B outflow only (not entity A's inflow)", async () => {
      const scope = (raw: RawData): RawData => ({
        ...raw, allAp: [], allAr: [], allManual: [], allBalances: [], allCards: [], allCardPayments: [],
        allForecasts: raw.allForecasts.filter(
          (f) => [entA, entB].includes(f.entityId) && f.month === WEEK,
        ),
      });
      const { forB } = await allThreeViews(scope);
      expect(forB.excelOut).toBe(Math.abs(TYPED_B));
      expect(forB.excelIn).toBe(0);
    });

    it("isolated: roll-up typed excelIn = entity A + entity B", async () => {
      const scope = (raw: RawData): RawData => ({
        ...raw, allAp: [], allAr: [], allManual: [], allBalances: [], allCards: [], allCardPayments: [],
        allForecasts: raw.allForecasts.filter(
          (f) => [entA, entB].includes(f.entityId) && f.month === WEEK,
        ),
      });
      const { rollup, forA, forB } = await allThreeViews(scope);
      expect(rollup.excelIn).toBe(forA.excelIn + forB.excelIn);
      expect(rollup.excelOut).toBe(forA.excelOut + forB.excelOut);
    });

    it("POST bulk mode=replace for entity A leaves entity B rows intact", async () => {
      await storage.replaceMonthlyForecasts(
        [{ month: WEEK, label: eName("Revenue"), amount: "9999", entityId: entA }],
        entA,
      );

      const all = await storage.getMonthlyForecasts();
      const forA = all.filter((f) => f.entityId === entA && f.month === WEEK);
      const forB = all.filter((f) => f.entityId === entB && f.month === WEEK);

      expect(forA.length).toBe(1);
      expect(Number(forA[0].amount)).toBe(9999);
      // Entity B's rows must survive.
      expect(forB.length).toBe(1);
      expect(Number(forB[0].amount)).toBe(TYPED_B);
    });

    it("DELETE all entity A typed forecasts leaves entity B rows intact", async () => {
      await storage.deleteAllMonthlyForecasts(entA);

      const all = await storage.getMonthlyForecasts();
      const forA = all.filter((f) => f.entityId === entA && f.month === WEEK);
      const forB = all.filter((f) => f.entityId === entB && f.month === WEEK);

      expect(forA.length).toBe(0);
      // Entity B's row must survive.
      expect(forB.length).toBe(1);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 8. Overall roll-up invariant: exact equality on isolated fixture
  // ─────────────────────────────────────────────────────────────────────────
  describe("overall roll-up invariant (exact, isolated)", () => {
    it("roll-up = entity A + entity B for all forecast components", async () => {
      // After typed-forecast delete tests above, entity A has no typed rows left.
      const { rollup, forA, forB } = await allThreeViews(scopeToTestEntities);

      // Every component of the forecast must add up exactly.
      expect(rollup.arIn).toBe(forA.arIn + forB.arIn);
      expect(rollup.apOut).toBe(forA.apOut + forB.apOut);
      expect(rollup.manualIn).toBe(forA.manualIn + forB.manualIn);
      expect(rollup.manualOut).toBe(forA.manualOut + forB.manualOut);
      expect(rollup.excelIn).toBe(forA.excelIn + forB.excelIn);
      expect(rollup.excelOut).toBe(forA.excelOut + forB.excelOut);
      expect(rollup.totalIn).toBe(forA.totalIn + forB.totalIn);
      expect(rollup.totalOut).toBe(forA.totalOut + forB.totalOut);
      expect(rollup.startingBalance).toBe(forA.startingBalance + forB.startingBalance);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // 9. Multi-select subset filters (EntityFilter = number[])
  // ─────────────────────────────────────────────────────────────────────────
  describe("multi-select entity subsets", () => {
    it("subset [entA, entB] equals the all-entities roll-up (isolated fixture)", async () => {
      const raw = await loadAllRaw();
      const rollup = computeTotalsFromRaw(raw, "all", scopeToTestEntities);
      const subset = computeTotalsFromRaw(raw, [entA, entB], scopeToTestEntities);
      expect(subset.arIn).toBe(rollup.arIn);
      expect(subset.apOut).toBe(rollup.apOut);
      expect(subset.manualIn).toBe(rollup.manualIn);
      expect(subset.manualOut).toBe(rollup.manualOut);
      expect(subset.excelIn).toBe(rollup.excelIn);
      expect(subset.excelOut).toBe(rollup.excelOut);
      expect(subset.totalIn).toBe(rollup.totalIn);
      expect(subset.totalOut).toBe(rollup.totalOut);
      expect(subset.startingBalance).toBe(rollup.startingBalance);
    });

    it("single-element subset [entA] equals the entA view", async () => {
      const raw = await loadAllRaw();
      const single = computeTotalsFromRaw(raw, entA, scopeToTestEntities);
      const subset = computeTotalsFromRaw(raw, [entA], scopeToTestEntities);
      expect(subset).toEqual(single);
    });

    it("transfer: subset containing both entities retains both legs (nets to zero)", async () => {
      const raw = await loadAllRaw();
      const subset = computeTotalsFromRaw(raw, [entA, entB], scopeToTestEntities);
      const forA = computeTotalsFromRaw(raw, entA, scopeToTestEntities);
      const forB = computeTotalsFromRaw(raw, entB, scopeToTestEntities);
      // Both legs present: subset manual flows are the sum of each side's view
      expect(subset.manualIn).toBe(forA.manualIn + forB.manualIn);
      expect(subset.manualOut).toBe(forA.manualOut + forB.manualOut);
    });

    it("transfer: subset [entA] shows only the outflow leg; [entB] only the inflow leg", async () => {
      const raw = await loadAllRaw();
      const onlyA = computeTotalsFromRaw(raw, [entA], scopeToTestEntities);
      const onlyB = computeTotalsFromRaw(raw, [entB], scopeToTestEntities);
      const forA = computeTotalsFromRaw(raw, entA, scopeToTestEntities);
      const forB = computeTotalsFromRaw(raw, entB, scopeToTestEntities);
      expect(onlyA.manualOut).toBe(forA.manualOut);
      expect(onlyA.manualIn).toBe(forA.manualIn);
      expect(onlyB.manualIn).toBe(forB.manualIn);
      expect(onlyB.manualOut).toBe(forB.manualOut);
    });
  });
});
