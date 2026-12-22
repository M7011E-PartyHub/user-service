import type { Queryable } from "./users";

/** Most friend links (accepted + pending) one user can have: keeps the table and the list endpoint bounded */
export const MAX_FRIEND_LINKS = 200;

export type FriendStatus = "accepted" | "incoming" | "outgoing";

export interface FriendEntry {
  userId: string;
  displayName: string;
  status: FriendStatus;
}

// Every statement uses $1, $2... placeholders: user input is never concatenated into SQL.

/** The friends list as the frontend shows it: accepted friends plus incoming and outgoing requests */
export async function listFriends(db: Queryable, me: string): Promise<FriendEntry[]> {
  const res = await db.query<FriendEntry>(
    `SELECT u.id AS "userId",
            u.display_name AS "displayName",
            CASE WHEN f.status = 'accepted' THEN 'accepted'
                 WHEN f.requester_id = $1   THEN 'outgoing'
                 ELSE 'incoming' END AS status
       FROM friendships f
       JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
      WHERE f.requester_id = $1 OR f.addressee_id = $1
      ORDER BY u.display_name, u.id`,
    [me],
  );
  return res.rows;
}

export async function userExists(db: Queryable, id: string): Promise<boolean> {
  const res = await db.query("SELECT 1 FROM users WHERE id = $1", [id]);
  return res.rowCount === 1;
}

export async function countFriendLinks(db: Queryable, id: string): Promise<number> {
  const res = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM friendships WHERE requester_id = $1 OR addressee_id = $1",
    [id],
  );
  return res.rows[0]!.n;
}

export type RequestResult = "created" | "accepted" | "already_friends" | "already_requested";

/**
 * Sends a friend request from `me` to `other`.
 * If `other` had already asked `me`, the two requests are the same wish, so it becomes a friendship.
 */
export async function sendFriendRequest(db: Queryable, me: string, other: string): Promise<RequestResult> {
  const existing = await db.query<{ requester_id: string; status: string }>(
    "SELECT requester_id, status FROM friendships WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)",
    [me, other],
  );
  const row = existing.rows[0];
  if (row) {
    if (row.status === "accepted") return "already_friends";
    if (row.requester_id === me) return "already_requested";
    await acceptFriendRequest(db, me, other);
    return "accepted";
  }
  // ON CONFLICT covers two requests crossing each other at the same moment
  const ins = await db.query(
    "INSERT INTO friendships (requester_id, addressee_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [me, other],
  );
  return ins.rowCount === 1 ? "created" : "already_requested";
}

/** `me` accepts the pending request that `requester` sent them. False if there is none. */
export async function acceptFriendRequest(db: Queryable, me: string, requester: string): Promise<boolean> {
  const res = await db.query(
    `UPDATE friendships SET status = 'accepted', responded_at = now()
      WHERE requester_id = $2 AND addressee_id = $1 AND status = 'pending'`,
    [me, requester],
  );
  return res.rowCount === 1;
}

/** Removes a friend, declines an incoming request or cancels an outgoing one. False if there was no link. */
export async function removeFriendLink(db: Queryable, me: string, other: string): Promise<boolean> {
  const res = await db.query(
    "DELETE FROM friendships WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)",
    [me, other],
  );
  return (res.rowCount ?? 0) > 0;
}
