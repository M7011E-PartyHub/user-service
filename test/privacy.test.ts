import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TOMBSTONE_TTL_MS, deleteAccount, isDeleted, purgeExpiredTombstones } from "../src/accounts";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import { backoffMs, purgeExpiredGuests, runOutboxOnce } from "../src/outbox";
import { createTestPool, hasDb, resetDb } from "./db";
import { FakeKeycloak, FakePublisher } from "./fakes";
import { ALICE_ID, BOB_ID, ISSUER, makeKeys, testConfig, type TestKeys } from "./helpers";

const POLICY = testConfig.policyVersion;
const count = async (pool: Pool, table: string) => (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

describe("outbox backoff", () => {
  it("grows exponentially and is capped at 5 minutes", () => {
    expect(backoffMs(1)).toBe(5_000);
    expect(backoffMs(2)).toBe(10_000);
    expect(backoffMs(3)).toBe(20_000);
    expect(backoffMs(30)).toBe(300_000);
  });
});

describe.skipIf(!hasDb)("data export, deletion and the outbox", () => {
  let pool: Pool;
  let keys: TestKeys;
  let app: ReturnType<typeof createApp>;
  let publisher: FakePublisher;
  let keycloak: FakeKeycloak;
  const as = async (opts: Parameters<TestKeys["sign"]>[0] = {}) => `Bearer ${await keys.sign(opts)}`;

  beforeAll(async () => {
    pool = createTestPool();
    keys = await makeKeys();
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    await resetDb(pool);
    await pool.query("TRUNCATE outbox, deleted_users");
    publisher = new FakePublisher();
    keycloak = new FakeKeycloak();
    app = createApp({ config: testConfig, auth: createAuth({ issuer: ISSUER, getKey: keys.getKey }), db: pool, keycloak });
  });

  async function fillAlice(): Promise<string> {
    const auth = await as({ username: "alice" });
    await request(app).put("/api/users/me/consents").set("Authorization", auth).send({ policyVersion: POLICY, terms: true, statistics: true });
    await request(app).put("/api/users/me").set("Authorization", auth).send({ displayName: "Alice B.", avatar: "rocket" });
    await request(app).get("/api/users/me").set("Authorization", await as({ sub: BOB_ID, username: "bob" }));
    await pool.query("INSERT INTO friendships (requester_id, addressee_id, status) VALUES ($1, $2, 'accepted')", [ALICE_ID, BOB_ID]);
    return auth;
  }

  describe("GET /api/users/me/export", () => {
    it("returns everything stored about the caller as a JSON download", async () => {
      const auth = await fillAlice();
      const res = await request(app).get("/api/users/me/export").set("Authorization", auth);
      expect(res.status).toBe(200);
      expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="partyhub-data-\d{4}-\d{2}-\d{2}\.json"$/);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body.format).toBe("partyhub-user-export/1");
      expect(res.body.account).toMatchObject({ id: ALICE_ID, username: "alice" });
      expect(res.body.profile).toMatchObject({ displayName: "Alice B.", avatar: "rocket" });
      expect(res.body.consents.map((c: { purpose: string }) => c.purpose).sort()).toEqual(["statistics", "terms"]);
      expect(res.body.consentHistory).toHaveLength(2);
      expect(res.body.friendships).toEqual([expect.objectContaining({ userId: BOB_ID, direction: "sent", status: "accepted" })]);
    });

    it("never includes other people's profile data", async () => {
      const auth = await fillAlice();
      const res = await request(app).get("/api/users/me/export").set("Authorization", auth);
      expect(JSON.stringify(res.body)).not.toContain("bob");
    });

    it("works for someone with no data yet and for guests", async () => {
      const fresh = await request(app).get("/api/users/me/export").set("Authorization", await as());
      expect(fresh.status).toBe(200);
      expect(fresh.body.profile).toBeNull();
      const guest = await request(app).get("/api/users/me/export").set("Authorization", await as({ roles: ["guest"] }));
      expect(guest.status).toBe(200);
      expect(guest.body.profile).toBeNull();
    });

    it("needs a token", async () => {
      expect((await request(app).get("/api/users/me/export")).status).toBe(401);
    });
  });

  describe("DELETE /api/users/me", () => {
    it("removes the personal data at once and queues the follow-up work", async () => {
      const auth = await fillAlice();
      const res = await request(app).delete("/api/users/me").set("Authorization", auth);
      expect(res.status).toBe(202);
      expect(res.body.status).toBe("accepted");

      // personal data of Alice is gone, Bob's profile stays
      for (const table of ["user_consents", "consent_history", "friendships"]) expect(await count(pool, table)).toBe(0);
      expect((await pool.query("SELECT id FROM users")).rows).toEqual([{ id: BOB_ID }]);
      // tombstone + two outbox rows
      expect(await isDeleted(pool, ALICE_ID)).toBe(true);
      const outbox = await pool.query("SELECT type, payload FROM outbox ORDER BY id");
      expect(outbox.rows.map((r) => r.type)).toEqual(["user.deleted", "keycloak.delete-user"]);
      expect(outbox.rows[0].payload).toMatchObject({ userId: ALICE_ID });
      expect(outbox.rows[0].payload.eventId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("the worker publishes user.deleted, removes the Keycloak account and empties the outbox", async () => {
      const auth = await fillAlice();
      await request(app).delete("/api/users/me").set("Authorization", auth);

      const done = await runOutboxOnce({ db: pool, publisher, keycloak });
      expect(done).toBe(2);
      expect(publisher.published).toHaveLength(1);
      expect(publisher.published[0]!.data.userId).toBe(ALICE_ID);
      expect(new Date(publisher.published[0]!.data.deletedAt).getTime()).not.toBeNaN();
      expect(keycloak.deleted).toEqual([ALICE_ID]);
      expect(await count(pool, "outbox")).toBe(0);
    });

    it("keeps retrying with backoff while the broker is down and publishes the same event id later", async () => {
      const auth = await fillAlice();
      await request(app).delete("/api/users/me").set("Authorization", auth);
      const eventId = (await pool.query("SELECT payload->>'eventId' AS id FROM outbox WHERE type = 'user.deleted'")).rows[0].id;

      publisher.failures = 1;
      expect(await runOutboxOnce({ db: pool, publisher, keycloak })).toBe(1); // only the Keycloak row succeeded
      const pending = await pool.query("SELECT attempts, last_error, next_attempt_at > now() AS waiting FROM outbox");
      expect(pending.rows).toEqual([{ attempts: 1, last_error: "broker unavailable", waiting: true }]);

      // not due yet: nothing happens
      expect(await runOutboxOnce({ db: pool, publisher, keycloak })).toBe(0);
      // make it due and retry
      await pool.query("UPDATE outbox SET next_attempt_at = now()");
      expect(await runOutboxOnce({ db: pool, publisher, keycloak })).toBe(1);
      expect(publisher.published[0]!.eventId).toBe(eventId);
      expect(await count(pool, "outbox")).toBe(0);
    });

    it("keeps the Keycloak deletion queued while Keycloak is down", async () => {
      const auth = await fillAlice();
      await request(app).delete("/api/users/me").set("Authorization", auth);
      keycloak.failDelete = 1;
      expect(await runOutboxOnce({ db: pool, publisher, keycloak })).toBe(1); // the event went out
      expect((await pool.query("SELECT type FROM outbox")).rows).toEqual([{ type: "keycloak.delete-user" }]);
      await pool.query("UPDATE outbox SET next_attempt_at = now()");
      expect(await runOutboxOnce({ db: pool, publisher, keycloak })).toBe(1);
      expect(keycloak.deleted).toEqual([ALICE_ID]);
    });

    it("refuses the still-valid token afterwards instead of recreating the profile", async () => {
      const auth = await fillAlice();
      await request(app).delete("/api/users/me").set("Authorization", auth);
      for (const [method, path] of [["get", "/api/users/me"], ["put", "/api/users/me"], ["get", "/api/users/me/export"], ["delete", "/api/users/me"]] as const) {
        const res = await request(app)[method](path).set("Authorization", auth).send({ displayName: "Back again" });
        expect(res.status, `${method} ${path}`).toBe(401);
        expect(res.body.error).toBe("account_deleted");
      }
      expect((await pool.query("SELECT id FROM users WHERE id = $1", [ALICE_ID])).rowCount).toBe(0);
    });

    it("rolls everything back if the transaction fails halfway", async () => {
      await fillAlice();
      await pool.query("ALTER TABLE outbox RENAME TO outbox_tmp");
      try {
        await expect(deleteAccount(pool, ALICE_ID)).rejects.toThrow();
      } finally {
        await pool.query("ALTER TABLE outbox_tmp RENAME TO outbox");
      }
      expect((await pool.query("SELECT 1 FROM users WHERE id = $1", [ALICE_ID])).rowCount).toBe(1);
      expect(await isDeleted(pool, ALICE_ID)).toBe(false);
    });

    it("lets a guest leave: nothing to delete locally, but the account and the event are queued", async () => {
      const guestId = "99999999-9999-4999-8999-999999999999";
      const res = await request(app).delete("/api/users/me").set("Authorization", await as({ sub: guestId, roles: ["guest"] }));
      expect(res.status).toBe(202);
      expect(await runOutboxOnce({ db: pool, publisher, keycloak })).toBe(2);
      expect(keycloak.deleted).toEqual([guestId]);
      expect(publisher.published[0]!.data.userId).toBe(guestId);
    });
  });

  describe("housekeeping", () => {
    it("purges expired tombstones only", async () => {
      await pool.query("INSERT INTO deleted_users (user_id, expires_at) VALUES ($1, now() - interval '1 minute'), ($2, now() + interval '1 hour')", [ALICE_ID, BOB_ID]);
      expect(await purgeExpiredTombstones(pool)).toBe(1);
      expect(await isDeleted(pool, BOB_ID)).toBe(true);
      expect(await isDeleted(pool, ALICE_ID)).toBe(false);
    });

    it("an expired tombstone no longer blocks the id", async () => {
      await pool.query("INSERT INTO deleted_users (user_id, expires_at) VALUES ($1, now() - interval '1 second')", [ALICE_ID]);
      expect(await isDeleted(pool, ALICE_ID)).toBe(false);
    });

    it("tombstones outlive the longest access token (guests: 2 h)", () => {
      expect(TOMBSTONE_TTL_MS).toBeGreaterThan(2 * 60 * 60 * 1000);
    });

    it("deletes guest accounts older than the maximum age through the normal deletion flow", async () => {
      const old1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const old2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      keycloak.oldGuests = [old1, old2];
      const now = new Date("2026-12-10T12:00:00Z");
      expect(await purgeExpiredGuests({ db: pool, keycloak }, 24, now)).toBe(2);
      expect(keycloak.lastCutoff?.toISOString()).toBe("2026-12-09T12:00:00.000Z");
      expect(await runOutboxOnce({ db: pool, publisher, keycloak })).toBe(4);
      expect(keycloak.deleted.sort()).toEqual([old1, old2]);
      expect(publisher.published.map((p) => p.data.userId).sort()).toEqual([old1, old2]);
    });
  });
});
