import { Pool } from "pg";
import { inject } from "vitest";

export const dbUrl = inject("dbUrl");
export const hasDb = dbUrl !== null;

export function createTestPool(): Pool {
  return new Pool({ connectionString: dbUrl ?? undefined, max: 4 });
}

/** Empties every table owned by the service (CASCADE follows the foreign keys) */
export async function resetDb(pool: Pool): Promise<void> {
  await pool.query("TRUNCATE users CASCADE");
}
