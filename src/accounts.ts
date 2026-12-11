import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

/** An access token lives 15 min (users) or 2 h (guests); tombstones outlive both */
export const TOMBSTONE_TTL_MS = 3 * 60 * 60 * 1000;

/**
 * Deletes everything the User service stores about a person and queues the follow-up work.
 * One transaction: the personal data goes away (ON DELETE CASCADE), a tombstone refuses the still-valid
 * token for a while, and two outbox rows are written - one tells the other services (user.deleted),
 * one removes the Keycloak account. If anything fails nothing is changed.
 */
export async function deleteAccount(db: Pool, userId: string, now: Date = new Date()): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM users WHERE id = $1", [userId]);
    await client.query(
      `INSERT INTO deleted_users (user_id, deleted_at, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET deleted_at = EXCLUDED.deleted_at, expires_at = EXCLUDED.expires_at`,
      [userId, now, new Date(now.getTime() + TOMBSTONE_TTL_MS)],
    );
    // The event id is created once and stored, so retries publish the same id (consumers can de-duplicate)
    await client.query("INSERT INTO outbox (type, payload) VALUES ('user.deleted', $1)", [
      JSON.stringify({ eventId: randomUUID(), userId, deletedAt: now.toISOString() }),
    ]);
    await client.query("INSERT INTO outbox (type, payload) VALUES ('keycloak.delete-user', $1)", [JSON.stringify({ userId })]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function isDeleted(db: Pick<Pool, "query">, userId: string): Promise<boolean> {
  const res = await db.query("SELECT 1 FROM deleted_users WHERE user_id = $1 AND expires_at > now()", [userId]);
  return (res.rowCount ?? 0) > 0;
}

export async function purgeExpiredTombstones(db: Pick<Pool, "query">): Promise<number> {
  const res = await db.query("DELETE FROM deleted_users WHERE expires_at <= now()");
  return res.rowCount ?? 0;
}
