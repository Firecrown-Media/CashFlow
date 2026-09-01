import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "@shared/schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export const db = drizzle(pool, { schema });

// Production deployments do not run drizzle-kit before starting. Keep this
// small additive migration here so old weekly forecast snapshots remain
// available when the manual Forecast vs Actual workflow is deployed.
export async function runDatabaseMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('weekly-forecasts-entity-scope-v1'))");
    await client.query(`
      ALTER TABLE weekly_forecasts
      ADD COLUMN IF NOT EXISTS entity_id integer NOT NULL DEFAULT 0
    `);
    await client.query("UPDATE weekly_forecasts SET entity_id = 0 WHERE entity_id IS NULL");
    await client.query("DROP INDEX IF EXISTS weekly_forecasts_week_category_uniq");
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS weekly_forecasts_week_category_entity_uniq
      ON weekly_forecasts (week_start, category_id, entity_id)
    `);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
