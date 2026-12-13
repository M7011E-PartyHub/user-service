import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import { defaultDisplayName, profileUpdateSchema } from "../src/profile";
import { createTestPool, hasDb, resetDb } from "./db";
import { FakeKeycloak } from "./fakes";
import { ALICE_ID, BOB_ID, ISSUER, makeKeys, testConfig, type TestKeys } from "./helpers";

describe("profile validation (no database needed)", () => {
  it("accepts normal names, tidying the spaces", () => {
    const r = profileUpdateSchema.safeParse({ displayName: "  Ana   María  " });
    expect(r.success).toBe(true);
    expect(r.success && r.data.displayName).toBe("Ana María");
  });

  it("accepts accents, other alphabets and a few symbols", () => {
    for (const name of ["Zoë", "Лена", "李雷", "O'Brien", "j.doe_99", "Anne-Marie"]) {
      expect(profileUpdateSchema.safeParse({ displayName: name }).success, name).toBe(true);
    }
  });

  it("rejects markup and other dangerous characters (XSS)", () => {
    for (const name of ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "a&b", 'say "hi"', "a;b", "a(b)", "a`b"]) {
      expect(profileUpdateSchema.safeParse({ displayName: name }).success, name).toBe(false);
    }
  });

  it("rejects names that are too short or too long", () => {
    expect(profileUpdateSchema.safeParse({ displayName: "A" }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ displayName: " A " }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ displayName: "x".repeat(31) }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ displayName: "x".repeat(30) }).success).toBe(true);
  });

  it("validates the avatar and rejects unknown fields and empty bodies", () => {
    expect(profileUpdateSchema.safeParse({ avatar: "rocket-2" }).success).toBe(true);
    expect(profileUpdateSchema.safeParse({ avatar: "../etc/passwd" }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ avatar: "Rocket" }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ displayName: "Alice", admin: true }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({}).success).toBe(false);
  });

  it("derives a safe default display name from the username", () => {
    expect(defaultDisplayName("alice")).toBe("alice");
    expect(defaultDisplayName("o'brien")).toBe("o'brien");
    expect(defaultDisplayName("x'; DROP TABLE users;--")).toBe("x' DROP TABLE users--");
    expect(defaultDisplayName("<<>>")).toBe("Player");
    expect(defaultDisplayName("a")).toBe("Player");
    expect(defaultDisplayName("y".repeat(50))).toHaveLength(30);
  });
});

describe.skipIf(!hasDb)("profile API", () => {
  let pool: Pool;
  let keys: TestKeys;
  let app: ReturnType<typeof createApp>;

  const as = async (opts: Parameters<TestKeys["sign"]>[0]) => `Bearer ${await keys.sign(opts)}`;
  const grantTerms = async (id: string) => {
    await pool.query("INSERT INTO users (id, display_name) VALUES ($1, 'tmp') ON CONFLICT (id) DO NOTHING", [id]);
    await pool.query(
      "INSERT INTO user_consents (user_id, purpose, granted, policy_version) VALUES ($1, 'terms', true, '2026-12-01')",
      [id],
    );
  };

  beforeAll(async () => {
    pool = createTestPool();
    keys = await makeKeys();
    app = createApp({ config: testConfig, auth: createAuth({ issuer: ISSUER, getKey: keys.getKey }), db: pool, keycloak: new FakeKeycloak() });
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    await resetDb(pool);
  });

  it("GET /ready is 200 when the database answers", async () => {
    const res = await request(app).get("/ready");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ready" });
  });

  it("GET /api/users/me creates the profile on first use, named after the username", async () => {
    const res = await request(app).get("/api/users/me").set("Authorization", await as({ username: "alice", roles: ["player"] }));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: ALICE_ID, username: "alice", roles: ["player"], guest: false });
    expect(res.body.profile).toMatchObject({ id: ALICE_ID, displayName: "alice", avatar: "default" });
    expect(res.body.consent).toEqual({ terms: false, statistics: false });
    const rows = await pool.query("SELECT count(*)::int AS n FROM users");
    expect(rows.rows[0].n).toBe(1);
  });

  it("GET /api/users/me twice does not create a second profile", async () => {
    const auth = await as({});
    await request(app).get("/api/users/me").set("Authorization", auth);
    await request(app).get("/api/users/me").set("Authorization", auth);
    const rows = await pool.query("SELECT count(*)::int AS n FROM users");
    expect(rows.rows[0].n).toBe(1);
  });

  it("GET /api/users/me for a guest returns no profile and stores nothing", async () => {
    const res = await request(app).get("/api/users/me").set("Authorization", await as({ username: "guest-ab12", roles: ["guest"] }));
    expect(res.status).toBe(200);
    expect(res.body.guest).toBe(true);
    expect(res.body.profile).toBeNull();
    const rows = await pool.query("SELECT count(*)::int AS n FROM users");
    expect(rows.rows[0].n).toBe(0);
  });

  it("PUT /api/users/me updates the display name and avatar", async () => {
    await grantTerms(ALICE_ID);
    const auth = await as({});
    const res = await request(app).put("/api/users/me").set("Authorization", auth).send({ displayName: "  Alice  B. ", avatar: "rocket" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: ALICE_ID, displayName: "Alice B.", avatar: "rocket" });
    const me = await request(app).get("/api/users/me").set("Authorization", auth);
    expect(me.body.profile.displayName).toBe("Alice B.");
  });

  it("PUT /api/users/me only changes the caller's own profile", async () => {
    await grantTerms(ALICE_ID);
    await request(app).get("/api/users/me").set("Authorization", await as({ sub: BOB_ID, username: "bob" }));
    await request(app).put("/api/users/me").set("Authorization", await as({})).send({ displayName: "Mine" });
    const bob = await pool.query("SELECT display_name FROM users WHERE id = $1", [BOB_ID]);
    expect(bob.rows[0].display_name).toBe("bob");
  });

  it("PUT /api/users/me needs the terms to be accepted first (403 consent_required)", async () => {
    const res = await request(app).put("/api/users/me").set("Authorization", await as({})).send({ displayName: "Alice" });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("consent_required");
  });

  it("PUT /api/users/me rejects <script> with a 400 and field details", async () => {
    const res = await request(app).put("/api/users/me").set("Authorization", await as({})).send({ displayName: "<script>alert(1)</script>" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("validation_error");
    expect(res.body.details[0].field).toBe("displayName");
  });

  it("PUT /api/users/me rejects an empty body and a missing body", async () => {
    const auth = await as({});
    expect((await request(app).put("/api/users/me").set("Authorization", auth).send({})).status).toBe(400);
    expect((await request(app).put("/api/users/me").set("Authorization", auth)).status).toBe(400);
  });

  it("PUT /api/users/me is forbidden for guests (403)", async () => {
    const res = await request(app).put("/api/users/me").set("Authorization", await as({ roles: ["guest"] })).send({ displayName: "Hacker" });
    expect(res.status).toBe(403);
  });

  it("PUT /api/users/me needs a token (401)", async () => {
    const res = await request(app).put("/api/users/me").send({ displayName: "Nobody" });
    expect(res.status).toBe(401);
  });

  it("a username with SQL in it is stored as harmless text", async () => {
    const res = await request(app).get("/api/users/me").set("Authorization", await as({ username: "x'; DROP TABLE users;--" }));
    expect(res.status).toBe(200);
    expect(res.body.profile.displayName).toBe("x' DROP TABLE users--");
    const rows = await pool.query("SELECT count(*)::int AS n FROM users");
    expect(rows.rows[0].n).toBe(1);
  });
});
