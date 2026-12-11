import type { Pool } from "pg";
import type { Queryable } from "./users";

export const PURPOSES = ["terms", "statistics"] as const;
export type Purpose = (typeof PURPOSES)[number];

export interface ConsentRow {
  purpose: Purpose;
  granted: boolean;
  policyVersion: string;
  updatedAt: string;
}

export async function listConsents(db: Queryable, userId: string): Promise<ConsentRow[]> {
  const res = await db.query<ConsentRow>(
    `SELECT purpose, granted, policy_version AS "policyVersion", updated_at AS "updatedAt"
       FROM user_consents WHERE user_id = $1 ORDER BY purpose`,
    [userId],
  );
  return res.rows;
}

export async function hasTerms(db: Queryable, userId: string): Promise<boolean> {
  const res = await db.query("SELECT 1 FROM user_consents WHERE user_id = $1 AND purpose = 'terms' AND granted", [userId]);
  return (res.rowCount ?? 0) > 0;
}

export async function listConsentHistory(db: Queryable, userId: string) {
  const res = await db.query<{ purpose: Purpose; granted: boolean; policyVersion: string; changedAt: string }>(
    `SELECT purpose, granted, policy_version AS "policyVersion", changed_at AS "changedAt"
       FROM consent_history WHERE user_id = $1 ORDER BY id`,
    [userId],
  );
  return res.rows;
}

/**
 * Stores the consents the user sent. The current state is updated and a history row is appended
 * only when something changed (new purpose, different answer or different policy version).
 */
export async function setConsents(
  db: Pool,
  userId: string,
  changes: Partial<Record<Purpose, boolean>>,
  policyVersion: string,
): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    for (const purpose of PURPOSES) {
      const granted = changes[purpose];
      if (granted === undefined) continue;
      const current = await client.query<{ granted: boolean; policy_version: string }>(
        "SELECT granted, policy_version FROM user_consents WHERE user_id = $1 AND purpose = $2 FOR UPDATE",
        [userId, purpose],
      );
      const row = current.rows[0];
      if (row && row.granted === granted && row.policy_version === policyVersion) continue;
      await client.query(
        `INSERT INTO user_consents (user_id, purpose, granted, policy_version) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, purpose)
         DO UPDATE SET granted = EXCLUDED.granted, policy_version = EXCLUDED.policy_version, updated_at = now()`,
        [userId, purpose, granted, policyVersion],
      );
      await client.query(
        "INSERT INTO consent_history (user_id, purpose, granted, policy_version) VALUES ($1, $2, $3, $4)",
        [userId, purpose, granted, policyVersion],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
