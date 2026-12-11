import type { Pool } from "pg";
import { deleteAccount, purgeExpiredTombstones } from "./accounts";
import type { EventPublisher } from "./events/publisher";
import type { KeycloakClient } from "./keycloak/admin";

interface OutboxRow {
  id: string;
  type: "user.deleted" | "keycloak.delete-user";
  payload: Record<string, string>;
  attempts: number;
}

export interface OutboxDeps {
  db: Pool;
  publisher: EventPublisher;
  keycloak: KeycloakClient;
}

const MAX_BACKOFF_MS = 5 * 60 * 1000;

export function backoffMs(attempts: number): number {
  return Math.min(5_000 * 2 ** Math.max(attempts - 1, 0), MAX_BACKOFF_MS);
}

/**
 * Processes the due outbox rows once. Rows are locked with FOR UPDATE SKIP LOCKED, so several
 * replicas can run this at the same time without handling the same row twice.
 * Delivery is at-least-once: a row is deleted only after its action succeeded.
 */
export async function runOutboxOnce(deps: OutboxDeps, batchSize = 20): Promise<number> {
  const client = await deps.db.connect();
  let done = 0;
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<OutboxRow>(
      `SELECT id, type, payload, attempts FROM outbox
        WHERE next_attempt_at <= now()
        ORDER BY id
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );
    for (const row of rows) {
      try {
        if (row.type === "user.deleted") {
          await deps.publisher.publishUserDeleted(row.payload.eventId!, {
            userId: row.payload.userId!,
            deletedAt: row.payload.deletedAt!,
          });
        } else {
          await deps.keycloak.deleteUser(row.payload.userId!);
        }
        await client.query("DELETE FROM outbox WHERE id = $1", [row.id]);
        done += 1;
      } catch (err) {
        const attempts = row.attempts + 1;
        console.error(`[outbox] ${row.type} failed (attempt ${attempts}): ${(err as Error).message}`);
        await client.query(
          `UPDATE outbox SET attempts = $2, last_error = $3,
                  next_attempt_at = now() + ($4 * interval '1 millisecond')
            WHERE id = $1`,
          [row.id, attempts, (err as Error).message.slice(0, 500), backoffMs(attempts)],
        );
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  return done;
}

/** Guest accounts expire: delete the ones older than maxAgeHours (same flow as a user deletion) */
export async function purgeExpiredGuests(
  deps: Pick<OutboxDeps, "db" | "keycloak">,
  maxAgeHours: number,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - maxAgeHours * 3_600_000);
  const ids = await deps.keycloak.listGuestsCreatedBefore(cutoff);
  for (const id of ids) {
    await deleteAccount(deps.db, id, now);
  }
  return ids.length;
}

export interface BackgroundJobs {
  stop(): void;
}

export function startBackgroundJobs(deps: OutboxDeps, opts: { intervalMs: number; guestMaxAgeHours: number }): BackgroundJobs {
  let stopped = false;
  let running = false;
  let ticks = 0;

  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      await runOutboxOnce(deps);
      // housekeeping every ~5 minutes
      if (ticks % Math.max(Math.round(300_000 / opts.intervalMs), 1) === 0) {
        await purgeExpiredTombstones(deps.db);
        await purgeExpiredGuests(deps, opts.guestMaxAgeHours);
      }
    } catch (err) {
      console.error("[jobs] error:", (err as Error).message);
    } finally {
      ticks += 1;
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), opts.intervalMs);
  void tick();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
