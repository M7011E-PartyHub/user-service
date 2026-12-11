import path from "node:path";

// SQL files live in <service>/migrations (src/db -> ../../migrations, same for dist/db)
export const MIGRATIONS_DIR = path.resolve(__dirname, "../../migrations");

/**
 * Applies (or reverts) the SQL migrations. node-pg-migrate is an ES module, so it is
 * loaded with a dynamic import. The advisory lock makes several replicas starting at the
 * same time safe: the others wait until the first one has finished.
 */
export async function runMigrations(
  databaseUrl: string,
  direction: "up" | "down" = "up",
  count: number = Infinity,
): Promise<number> {
  const { runner } = await import("node-pg-migrate");
  const applied = await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction,
    count,
    migrationsTable: "pgmigrations",
    checkOrder: true,
    advisoryLockMode: "wait",
    log: () => undefined,
  });
  return applied.length;
}
