import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import { createTestPool, hasDb, resetDb } from "./db";
import { FakeKeycloak } from "./fakes";
import { ALICE_ID, BOB_ID, ISSUER, makeKeys, testConfig, type TestKeys } from "./helpers";

const CAROL_ID = "33333333-3333-4333-8333-333333333333";

describe.skipIf(!hasDb)("friends API", () => {
  let pool: Pool;
  let keys: TestKeys;
  let app: ReturnType<typeof createApp>;

  const as = async (sub: string, username: string, roles = ["player"]) =>
    `Bearer ${await keys.sign({ sub, username, roles })}`;
  const alice = () => as(ALICE_ID, "alice");
  const bob = () => as(BOB_ID, "bob");
  const mkUser = async (id: string, name: string, terms = true) => {
    await pool.query("INSERT INTO users (id, display_name) VALUES ($1, $2)", [id, name]);
    if (terms)
      await pool.query(
        "INSERT INTO user_consents (user_id, purpose, granted, policy_version) VALUES ($1, 'terms', true, '2026-12-01')",
        [id],
      );
  };
  const send = async (auth: string, userId: string) => request(app).post("/api/users/me/friends").set("Authorization", auth).send({ userId });
  const list = async (auth: string) => (await request(app).get("/api/users/me/friends").set("Authorization", auth)).body.items;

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
    await mkUser(ALICE_ID, "Alice");
    await mkUser(BOB_ID, "Bob");
  });

  it("needs a token", async () => {
    expect((await request(app).get("/api/users/me/friends")).status).toBe(401);
  });

  it("refuses guests", async () => {
    const g = await as("99999999-9999-4999-8999-999999999999", "guest-1", ["guest"]);
    expect((await request(app).get("/api/users/me/friends").set("Authorization", g)).status).toBe(403);
    expect((await send(g, BOB_ID)).status).toBe(403);
  });

  it("starts empty", async () => {
    expect(await list(await alice())).toEqual([]);
  });

  it("request -> incoming/outgoing -> accept -> both see accepted", async () => {
    const r = await send(await alice(), BOB_ID);
    expect(r.status).toBe(201);
    expect(await list(await alice())).toEqual([{ userId: BOB_ID, displayName: "Bob", status: "outgoing" }]);
    expect(await list(await bob())).toEqual([{ userId: ALICE_ID, displayName: "Alice", status: "incoming" }]);
    const a = await request(app).post(`/api/users/me/friends/${ALICE_ID}/accept`).set("Authorization", await bob());
    expect(a.status).toBe(200);
    expect((await list(await alice()))[0].status).toBe("accepted");
    expect((await list(await bob()))[0].status).toBe("accepted");
  });

  it("the requester cannot accept their own request", async () => {
    await send(await alice(), BOB_ID);
    const res = await request(app).post(`/api/users/me/friends/${BOB_ID}/accept`).set("Authorization", await alice());
    expect(res.status).toBe(404);
    expect((await list(await alice()))[0].status).toBe("outgoing");
  });

  it("rejects yourself, unknown ids, bad bodies and extra fields", async () => {
    expect((await send(await alice(), ALICE_ID)).body.error).toBe("cannot_befriend_self");
    const unknown = await send(await alice(), CAROL_ID);
    expect(unknown.status).toBe(404);
    expect((await send(await alice(), "not-a-uuid")).status).toBe(400);
    const extra = await request(app).post("/api/users/me/friends").set("Authorization", await alice()).send({ userId: BOB_ID, status: "accepted" });
    expect(extra.status).toBe(400);
    expect((await request(app).post("/api/users/me/friends/x/accept").set("Authorization", await alice())).status).toBe(400);
    expect((await request(app).delete("/api/users/me/friends/x").set("Authorization", await alice())).status).toBe(400);
  });

  it("answers 409 for duplicates in either direction state", async () => {
    await send(await alice(), BOB_ID);
    expect((await send(await alice(), BOB_ID)).body.error).toBe("request_exists");
    await request(app).post(`/api/users/me/friends/${ALICE_ID}/accept`).set("Authorization", await bob());
    expect((await send(await alice(), BOB_ID)).body.error).toBe("already_friends");
    expect((await send(await bob(), ALICE_ID)).body.error).toBe("already_friends");
  });

  it("crossing requests become a friendship", async () => {
    await send(await alice(), BOB_ID);
    const r = await send(await bob(), ALICE_ID);
    expect(r.status).toBe(200);
    expect((await list(await alice()))[0].status).toBe("accepted");
  });

  it("remove, decline and cancel delete the link for both", async () => {
    await send(await alice(), BOB_ID);
    expect((await request(app).delete(`/api/users/me/friends/${ALICE_ID}`).set("Authorization", await bob())).status).toBe(204);
    expect(await list(await alice())).toEqual([]);
    await send(await alice(), BOB_ID);
    expect((await request(app).delete(`/api/users/me/friends/${BOB_ID}`).set("Authorization", await alice())).status).toBe(204);
    expect((await request(app).delete(`/api/users/me/friends/${BOB_ID}`).set("Authorization", await alice())).status).toBe(404);
  });

  it("requires accepted terms to send or accept", async () => {
    await pool.query("DELETE FROM user_consents WHERE user_id = $1", [ALICE_ID]);
    expect((await send(await alice(), BOB_ID)).body.error).toBe("consent_required");
  });

  it("only exposes other people's id and display name", async () => {
    await send(await alice(), BOB_ID);
    const item = (await list(await alice()))[0];
    expect(Object.keys(item).sort()).toEqual(["displayName", "status", "userId"]);
  });

  it("deleting an account removes its friend links", async () => {
    await send(await alice(), BOB_ID);
    await request(app).delete("/api/users/me").set("Authorization", await bob());
    expect(await list(await alice())).toEqual([]);
  });

  it("is safe against SQL injection in ids", async () => {
    const res = await request(app).delete("/api/users/me/friends/1'%3BDROP%20TABLE%20users%3B--").set("Authorization", await alice());
    expect(res.status).toBe(400);
    expect((await pool.query("SELECT count(*)::int n FROM users")).rows[0].n).toBe(2);
  });
});
