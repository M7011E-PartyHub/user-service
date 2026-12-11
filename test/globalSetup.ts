import { Client } from "pg";
import type { TestProject } from "vitest/node";
import { runMigrations } from "../src/db/migrate";

declare module "vitest" {
  export interface ProvidedContext {
    /** URL of the test database, or null when Postgres is not reachable (DB tests are then skipped) */
    dbUrl: string | null;
  }
}

const DEFAULT_URL = "postgres://partyhub:change-me-local@127.0.0.1:5432/userdb_test";

export default async function setup(project: TestProject): Promise<void> {
  const url = process.env.TEST_DATABASE_URL ?? DEFAULT_URL;
  const dbName = new URL(url).pathname.slice(1);

  try {
    if (!/^[A-Za-z0-9_]+$/.test(dbName)) {
      throw new Error(`unsafe database name "${dbName}"`);
    }
    // Create the test database if it does not exist yet (connect to the maintenance db first)
    const adminUrl = new URL(url);
    adminUrl.pathname = "/postgres";
    const admin = new Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
      if (exists.rowCount === 0) {
        // Identifiers cannot be parameterised; the name was validated above
        await admin.query(`CREATE DATABASE "${dbName}"`);
      }
    } finally {
      await admin.end();
    }
    await runMigrations(url);
    project.provide("dbUrl", url);
  } catch (err) {
    console.warn(
      `\n[tests] PostgreSQL not available (${(err as Error).message}).\n` +
        `[tests] Database tests will be SKIPPED. Set TEST_DATABASE_URL to run them.\n`,
    );
    project.provide("dbUrl", null);
  }
}
