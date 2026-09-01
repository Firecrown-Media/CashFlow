/**
 * Integration tests for the Motion Museum LOC startup migration.
 *
 * The migration must be durably idempotent and concurrency-safe: the legacy
 * snapshot (mm_loc_settings + mm_loc_draws), the new facility/entry inserts,
 * and the migration_flags completion marker all happen inside one transaction
 * holding an advisory lock, so concurrent app instances produce exactly one
 * facility with one copy of each ledger entry, and renaming/deleting the
 * migrated facility never re-triggers migration.
 *
 * These tests run against the real shared database using a THROWAWAY
 * migration key and facility name, seed the actual legacy tables, and fully
 * restore all touched state (legacy rows, created facilities, flags) after.
 */

import { describe, it, expect, afterAll } from "vitest";
import { db, pool } from "../server/db";
import { storage } from "../server/storage";
import { linesOfCredit, locEntries, migrationFlags, mmLocSettings, mmLocDraws } from "../shared/schema";
import { eq, inArray } from "drizzle-orm";

// Isolated key/name so tests never touch the production migration state.
const TEST_KEY = "__test-mm-loc-migration";
const TEST_NAME = "__test Motion Museum LOC";

const seededDrawIds: number[] = [];
let seededSettingsId: number | null = null;
let preexistingSettings = false;

async function cleanupArtifacts() {
  const created = await db.select().from(linesOfCredit).where(eq(linesOfCredit.name, TEST_NAME));
  if (created.length > 0) {
    const ids = created.map(l => l.id);
    await db.delete(locEntries).where(inArray(locEntries.locId, ids));
    await db.delete(linesOfCredit).where(inArray(linesOfCredit.id, ids));
  }
  await db.delete(migrationFlags).where(eq(migrationFlags.key, TEST_KEY));
}

async function removeSeededLegacyRows() {
  if (seededDrawIds.length > 0) {
    await db.delete(mmLocDraws).where(inArray(mmLocDraws.id, seededDrawIds));
    seededDrawIds.length = 0;
  }
  if (seededSettingsId != null) {
    await db.delete(mmLocSettings).where(eq(mmLocSettings.id, seededSettingsId));
    seededSettingsId = null;
  }
}

afterAll(async () => {
  await cleanupArtifacts();
  await removeSeededLegacyRows();
  await pool.end();
});

describe("Motion Museum LOC migration", () => {
  it("transfers the legacy limit and every draw exactly once under concurrent invocation", async () => {
    await cleanupArtifacts();
    // Seed real legacy tables (only if a settings row doesn't already exist —
    // the table is single-row by convention; reuse the live row if present).
    const [existingSettings] = await db.select().from(mmLocSettings).limit(1);
    preexistingSettings = !!existingSettings;
    let expectedLimit: number;
    if (existingSettings) {
      expectedLimit = Number(existingSettings.creditLimit);
    } else {
      const [s] = await db.insert(mmLocSettings).values({ creditLimit: "99000" }).returning();
      seededSettingsId = s.id;
      expectedLimit = 99000;
    }
    const preDraws = await db.select().from(mmLocDraws);
    const [d1] = await db.insert(mmLocDraws).values({ date: "2026-01-05", amount: "1000", type: "draw", note: "__t1" }).returning();
    const [d2] = await db.insert(mmLocDraws).values({ date: "2026-02-05", amount: "250", type: "repayment", note: null }).returning();
    seededDrawIds.push(d1.id, d2.id);
    const expectedEntryCount = preDraws.length + 2;

    // Two "app instances" start simultaneously: exactly one migrates.
    const results = await Promise.all([
      storage.migrateMmLocTransactionally(TEST_KEY, TEST_NAME),
      storage.migrateMmLocTransactionally(TEST_KEY, TEST_NAME),
    ]);
    expect(results.filter(r => r === "migrated")).toHaveLength(1);
    expect(results.filter(r => r === "already-done")).toHaveLength(1);

    const created = (await storage.getLinesOfCredit()).filter(l => l.name === TEST_NAME);
    expect(created).toHaveLength(1);
    expect(Number(created[0].creditLimit)).toBe(expectedLimit);
    expect(created[0].entityId).toBeNull(); // default entity scope

    const entries = (await storage.getLocEntries()).filter(e => e.locId === created[0].id);
    expect(entries).toHaveLength(expectedEntryCount);
    const t1 = entries.find(e => e.note === "__t1");
    expect(t1?.type).toBe("draw");
    expect(Number(t1?.amount)).toBe(1000);
    expect(await storage.isMigrationComplete(TEST_KEY)).toBe(true);
  });

  it("never re-migrates after the flag is set, even if the facility is renamed or deleted", async () => {
    // Rename the migrated facility — flag, not name, is the marker.
    const [fac] = await db.select().from(linesOfCredit).where(eq(linesOfCredit.name, TEST_NAME));
    await db.update(linesOfCredit).set({ name: TEST_NAME + " renamed" }).where(eq(linesOfCredit.id, fac.id));
    expect(await storage.migrateMmLocTransactionally(TEST_KEY, TEST_NAME)).toBe("already-done");
    // Delete it entirely — still no re-migration.
    await storage.deleteLineOfCredit(fac.id);
    expect(await storage.migrateMmLocTransactionally(TEST_KEY, TEST_NAME)).toBe("already-done");
    expect((await storage.getLinesOfCredit()).filter(l => l.name.startsWith(TEST_NAME))).toHaveLength(0);
  });

  it("with the flag cleared but a same-named facility present, only marks done (no duplicate)", async () => {
    await db.delete(migrationFlags).where(eq(migrationFlags.key, TEST_KEY));
    const loc = await storage.createLineOfCredit({ name: TEST_NAME, creditLimit: "1", entityId: null });
    expect(await storage.migrateMmLocTransactionally(TEST_KEY, TEST_NAME)).toBe("existing");
    expect((await storage.getLinesOfCredit()).filter(l => l.name === TEST_NAME)).toHaveLength(1);
    expect(await storage.isMigrationComplete(TEST_KEY)).toBe(true);
    await storage.deleteLineOfCredit(loc.id);
  });

  it("with no legacy data, marks done without creating anything", async () => {
    // Only meaningful when this test run seeded the settings row (a live
    // environment with real legacy data would legitimately migrate).
    await removeSeededLegacyRows();
    if (preexistingSettings) return; // live legacy data present — skip
    await db.delete(migrationFlags).where(eq(migrationFlags.key, TEST_KEY));
    expect(await storage.migrateMmLocTransactionally(TEST_KEY, TEST_NAME)).toBe("empty");
    expect((await storage.getLinesOfCredit()).filter(l => l.name === TEST_NAME)).toHaveLength(0);
    expect(await storage.isMigrationComplete(TEST_KEY)).toBe(true);
  });

  it("a legacy write racing the migration is never silently lost", async () => {
    // The locked legacy-write path must either land BEFORE the migration
    // snapshot (and be included in the new facility) or observe the completed
    // flag and be rejected (null). Race many interleavings to exercise both.
    await cleanupArtifacts();
    for (let round = 0; round < 3; round++) {
      await cleanupArtifacts();
      const [writeResult, migrateResult] = await Promise.all([
        storage.addMmLocDrawLocked(TEST_KEY, { date: "2026-03-01", amount: "777", type: "draw", note: `__race${round}` }),
        storage.migrateMmLocTransactionally(TEST_KEY, TEST_NAME),
      ]);
      expect(["migrated", "already-done", "existing", "empty"]).toContain(migrateResult);
      const created = (await storage.getLinesOfCredit()).filter(l => l.name === TEST_NAME);
      if (writeResult !== null) {
        // Write won the lock: it must appear in the migrated ledger.
        seededDrawIds.push(writeResult.id);
        expect(migrateResult).toBe("migrated");
        expect(created).toHaveLength(1);
        const entries = (await storage.getLocEntries()).filter(e => e.locId === created[0].id);
        expect(entries.some(e => e.note === `__race${round}` && Number(e.amount) === 777)).toBe(true);
      } else {
        // Migration won: the write was rejected, so nothing was lost.
        expect(writeResult).toBeNull();
      }
      // Frozen afterwards: subsequent legacy writes are always rejected.
      expect(await storage.addMmLocDrawLocked(TEST_KEY, { date: "2026-03-02", amount: "1", type: "draw", note: null })).toBeNull();
      expect(await storage.upsertMmLocCreditLimitLocked(TEST_KEY, "5")).toBeNull();
      expect(await storage.deleteMmLocDrawLocked(TEST_KEY, 999999)).toBeNull();
    }
  });

  it("marker helpers are idempotent", async () => {
    await storage.markMigrationComplete(TEST_KEY);
    await storage.markMigrationComplete(TEST_KEY); // no unique-violation throw
    expect(await storage.isMigrationComplete(TEST_KEY)).toBe(true);
  });
});

describe("LOC storage entity scoping", () => {
  it("createLineOfCredit stores nullable entityId and deleteLineOfCredit removes its entries", async () => {
    const loc = await storage.createLineOfCredit({ name: "__test LOC scoping", creditLimit: "100", entityId: null });
    await storage.createLocEntry({ locId: loc.id, date: "2026-09-01", amount: "10", type: "draw", note: null });
    expect((await storage.getLocEntries()).some(e => e.locId === loc.id)).toBe(true);
    expect(await storage.deleteLineOfCredit(loc.id)).toBe(true);
    expect((await storage.getLocEntries()).some(e => e.locId === loc.id)).toBe(false);
  });
});
