import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { getProfile, updateProfile, upsertUserIfMissing } from "../src/db/users";
import { createTestPool, dbUrl, hasDb, resetDb } from "./db";
import { ALICE_ID, BOB_ID } from "./helpers";

const CAROL_ID = "33333333-3333-4333-8333-333333333333";

describe.skipIf(!hasDb)("database schema", () => {
  let pool: Pool;

  beforeAll(() => {
    pool = createTestPool();
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    await resetDb(pool);
  });

  describe("migrations", () => {
    it("create every table", async () => {
      const res = await pool.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
      );
      const names = res.rows.map((r) => r.table_name);
      for (const t of ["users", "user_consents", "consent_history", "friendships", "pgmigrations"]) {
        expect(names).toContain(t);
      }
    });

    it("can be reverted and applied again (down then up)", async () => {
      const reverted = await runMigrations(dbUrl!, "down", Infinity);
      expect(reverted).toBeGreaterThanOrEqual(3);
      const gone = await pool.query("SELECT to_regclass('public.users') AS t");
      expect(gone.rows[0].t).toBeNull();

      const applied = await runMigrations(dbUrl!, "up");
      expect(applied).toBe(reverted);
      const back = await pool.query("SELECT to_regclass('public.users') AS t");
      expect(back.rows[0].t).toBe("users");
    });

    it("are idempotent: running up twice applies nothing the second time", async () => {
      expect(await runMigrations(dbUrl!, "up")).toBe(0);
    });
  });

  describe("constraints", () => {
    it("reject a blank display name", async () => {
      await expect(
        pool.query("INSERT INTO users (id, display_name) VALUES ($1, $2)", [ALICE_ID, "  "]),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("reject an unknown consent purpose", async () => {
      await upsertUserIfMissing(pool, ALICE_ID, "Alice");
      await expect(
        pool.query(
          "INSERT INTO user_consents (user_id, purpose, granted, policy_version) VALUES ($1, 'marketing', true, 'v1')",
          [ALICE_ID],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("reject consent for a user that does not exist (foreign key)", async () => {
      await expect(
        pool.query(
          "INSERT INTO user_consents (user_id, purpose, granted, policy_version) VALUES ($1, 'terms', true, 'v1')",
          [ALICE_ID],
        ),
      ).rejects.toMatchObject({ code: "23503" });
    });

    it("reject a friendship with yourself", async () => {
      await upsertUserIfMissing(pool, ALICE_ID, "Alice");
      await expect(
        pool.query("INSERT INTO friendships (requester_id, addressee_id) VALUES ($1, $1)", [ALICE_ID]),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("reject the same friendship in the opposite direction", async () => {
      await upsertUserIfMissing(pool, ALICE_ID, "Alice");
      await upsertUserIfMissing(pool, BOB_ID, "Bob");
      await pool.query("INSERT INTO friendships (requester_id, addressee_id) VALUES ($1, $2)", [ALICE_ID, BOB_ID]);
      await expect(
        pool.query("INSERT INTO friendships (requester_id, addressee_id) VALUES ($1, $2)", [BOB_ID, ALICE_ID]),
      ).rejects.toMatchObject({ code: "23505" });
    });

    it("reject an unknown friendship status", async () => {
      await upsertUserIfMissing(pool, ALICE_ID, "Alice");
      await upsertUserIfMissing(pool, BOB_ID, "Bob");
      await expect(
        pool.query("INSERT INTO friendships (requester_id, addressee_id, status) VALUES ($1, $2, 'blocked')", [
          ALICE_ID,
          BOB_ID,
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("deleting a user removes their consents, history and friendships (ON DELETE CASCADE)", async () => {
      await upsertUserIfMissing(pool, ALICE_ID, "Alice");
      await upsertUserIfMissing(pool, BOB_ID, "Bob");
      await upsertUserIfMissing(pool, CAROL_ID, "Carol");
      await pool.query("INSERT INTO user_consents (user_id, purpose, granted, policy_version) VALUES ($1, 'terms', true, 'v1')", [ALICE_ID]);
      await pool.query("INSERT INTO consent_history (user_id, purpose, granted, policy_version) VALUES ($1, 'terms', true, 'v1')", [ALICE_ID]);
      await pool.query("INSERT INTO friendships (requester_id, addressee_id) VALUES ($1, $2)", [ALICE_ID, BOB_ID]);
      await pool.query("INSERT INTO friendships (requester_id, addressee_id) VALUES ($1, $2)", [CAROL_ID, ALICE_ID]);

      await pool.query("DELETE FROM users WHERE id = $1", [ALICE_ID]);

      for (const table of ["user_consents", "consent_history"]) {
        const r = await pool.query(`SELECT count(*)::int AS n FROM ${table}`);
        expect(r.rows[0].n).toBe(0);
      }
      const f = await pool.query("SELECT count(*)::int AS n FROM friendships");
      expect(f.rows[0].n).toBe(0);
      // other users are untouched
      const u = await pool.query("SELECT count(*)::int AS n FROM users");
      expect(u.rows[0].n).toBe(2);
    });
  });

  describe("repository", () => {
    it("upsertUserIfMissing creates the profile once and never overwrites it", async () => {
      await upsertUserIfMissing(pool, ALICE_ID, "Alice");
      await upsertUserIfMissing(pool, ALICE_ID, "Somebody else");
      const profile = await getProfile(pool, ALICE_ID);
      expect(profile?.displayName).toBe("Alice");
      expect(profile?.avatar).toBe("default");
    });

    it("getProfile returns null for an unknown user", async () => {
      expect(await getProfile(pool, ALICE_ID)).toBeNull();
    });

    it("updateProfile changes only the given fields and bumps updated_at", async () => {
      await upsertUserIfMissing(pool, ALICE_ID, "Alice");
      const before = await getProfile(pool, ALICE_ID);
      await new Promise((r) => setTimeout(r, 15));
      const updated = await updateProfile(pool, ALICE_ID, { avatar: "rocket" });
      expect(updated?.displayName).toBe("Alice");
      expect(updated?.avatar).toBe("rocket");
      expect(new Date(updated!.updatedAt).getTime()).toBeGreaterThan(new Date(before!.updatedAt).getTime());
    });
  });

  describe("SQL injection (REQ21)", () => {
    const attacks = [
      "Robert'); DROP TABLE users;--",
      "' OR '1'='1",
      "'; UPDATE users SET a=1;--",
      '"; DELETE FROM users; --',
    ];

    for (const attack of attacks) {
      it(`stores ${JSON.stringify(attack)} as plain text and leaves the schema intact`, async () => {
        await upsertUserIfMissing(pool, BOB_ID, "Bob");
        await upsertUserIfMissing(pool, ALICE_ID, "Alice");
        await updateProfile(pool, ALICE_ID, { displayName: attack });

        const alice = await getProfile(pool, ALICE_ID);
        expect(alice?.displayName).toBe(attack);
        // the injected statements did not run: the table exists and Bob is untouched
        const bob = await getProfile(pool, BOB_ID);
        expect(bob?.displayName).toBe("Bob");
      });
    }

    it("looking a user up with an injection payload as id is a harmless type error, not a leak", async () => {
      await upsertUserIfMissing(pool, ALICE_ID, "Alice");
      await expect(getProfile(pool, "' OR '1'='1")).rejects.toMatchObject({ code: "22P02" });
    });
  });
});
