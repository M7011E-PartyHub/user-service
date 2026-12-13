import type { Pool } from "pg";

/** Anything with a parameterised query(): a Pool or a PoolClient inside a transaction */
export type Queryable = Pick<Pool, "query">;

export interface Profile {
  id: string;
  displayName: string;
  avatar: string;
  createdAt: string;
  updatedAt: string;
}

const PROFILE_COLUMNS = `id,
  display_name AS "displayName",
  avatar,
  created_at AS "createdAt",
  updated_at AS "updatedAt"`;

// Every statement below uses $1, $2... placeholders: user input is never concatenated into SQL.

export async function upsertUserIfMissing(db: Queryable, id: string, displayName: string): Promise<void> {
  await db.query("INSERT INTO users (id, display_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [id, displayName]);
}

export async function getProfile(db: Queryable, id: string): Promise<Profile | null> {
  const res = await db.query<Profile>(`SELECT ${PROFILE_COLUMNS} FROM users WHERE id = $1`, [id]);
  return res.rows[0] ?? null;
}

export async function updateProfile(
  db: Queryable,
  id: string,
  changes: { displayName?: string; avatar?: string },
): Promise<Profile | null> {
  const res = await db.query<Profile>(
    `UPDATE users
        SET display_name = COALESCE($2, display_name),
            avatar       = COALESCE($3, avatar),
            updated_at   = now()
      WHERE id = $1
      RETURNING ${PROFILE_COLUMNS}`,
    [id, changes.displayName ?? null, changes.avatar ?? null],
  );
  return res.rows[0] ?? null;
}

export interface FriendshipRow {
  userId: string;
  direction: "sent" | "received";
  status: "pending" | "accepted";
  createdAt: string;
}

/** Friendships of a user, seen from that user (the other person's id only) */
export async function listFriendships(db: Queryable, userId: string): Promise<FriendshipRow[]> {
  const res = await db.query<FriendshipRow>(
    `SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS "userId",
            CASE WHEN requester_id = $1 THEN 'sent' ELSE 'received' END        AS direction,
            status,
            created_at AS "createdAt"
       FROM friendships
      WHERE requester_id = $1 OR addressee_id = $1
      ORDER BY created_at`,
    [userId],
  );
  return res.rows;
}
