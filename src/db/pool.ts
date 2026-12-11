import { Pool } from "pg";

export function createPool(databaseUrl: string): Pool {
  const pool = new Pool({ connectionString: databaseUrl, max: 10 });
  // An idle client can fail (e.g. Postgres restarts); log it instead of crashing the process
  pool.on("error", (err) => {
    console.error("Unexpected PostgreSQL pool error:", err.message);
  });
  return pool;
}
