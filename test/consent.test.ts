import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import { createTestPool, hasDb, resetDb } from "./db";
import { FakeKeycloak } from "./fakes";
import { ALICE_ID, ISSUER, makeKeys, testConfig, type TestKeys } from "./helpers";

const POLICY = testConfig.policyVersion;

describe.skipIf(!hasDb)("consent API", () => {
  let pool: Pool;
  let keys: TestKeys;
  let app: ReturnType<typeof createApp>;
  const as = async (opts: Parameters<TestKeys["sign"]>[0] = {}) => `Bearer ${await keys.sign(opts)}`;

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

  it("GET shows nothing granted for a new user", async () => {
    const res = await request(app).get("/api/users/me/consents").set("Authorization", await as());
    expect(res.status).toBe(200);
    expect(res.body.currentPolicyVersion).toBe(POLICY);
    expect(res.body.consents.terms).toEqual({ granted: false, policyVersion: null, updatedAt: null });
    expect(res.body.consents.statistics.granted).toBe(false);
  });

  it("PUT stores the consents and GET /me reflects them", async () => {
    const auth = await as();
    const put = await request(app).put("/api/users/me/consents").set("Authorization", auth).send({ policyVersion: POLICY, terms: true, statistics: false });
    expect(put.status).toBe(200);
    expect(put.body.consents.terms).toMatchObject({ granted: true, policyVersion: POLICY });
    expect(put.body.consents.statistics.granted).toBe(false);

    const me = await request(app).get("/api/users/me").set("Authorization", auth);
    expect(me.body.consent).toEqual({ terms: true, statistics: false });
  });

  it("keeps a history entry only when something changed", async () => {
    const auth = await as();
    const send = (body: object) => request(app).put("/api/users/me/consents").set("Authorization", auth).send({ policyVersion: POLICY, ...body });
    await send({ terms: true, statistics: true });
    await send({ terms: true, statistics: true }); // same answers: no new rows
    await send({ statistics: false }); // withdrawn: one new row
    const rows = await pool.query("SELECT purpose, granted FROM consent_history WHERE user_id = $1 ORDER BY id", [ALICE_ID]);
    expect(rows.rows).toEqual([
      { purpose: "terms", granted: true },
      { purpose: "statistics", granted: true },
      { purpose: "statistics", granted: false },
    ]);
    const current = await pool.query("SELECT granted FROM user_consents WHERE user_id = $1 AND purpose = 'statistics'", [ALICE_ID]);
    expect(current.rows[0].granted).toBe(false);
  });

  it("rejects an outdated policy version with 409", async () => {
    const res = await request(app).put("/api/users/me/consents").set("Authorization", await as()).send({ policyVersion: "1999-01-01", terms: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("policy_outdated");
    expect(res.body.currentPolicyVersion).toBe(POLICY);
  });

  it("validates the body (unknown purpose, non-boolean, empty)", async () => {
    const auth = await as();
    const put = (body: object) => request(app).put("/api/users/me/consents").set("Authorization", auth).send(body);
    expect((await put({ policyVersion: POLICY, marketing: true })).status).toBe(400);
    expect((await put({ policyVersion: POLICY, terms: "yes" })).status).toBe(400);
    expect((await put({ policyVersion: POLICY })).status).toBe(400);
    expect((await put({ terms: true })).status).toBe(400);
  });

  it("is not available to guests (403) nor without a token (401)", async () => {
    expect((await request(app).get("/api/users/me/consents").set("Authorization", await as({ roles: ["guest"] }))).status).toBe(403);
    expect((await request(app).put("/api/users/me/consents").send({ policyVersion: POLICY, terms: true })).status).toBe(401);
  });

  it("lets the user edit the profile once the terms are accepted", async () => {
    const auth = await as();
    await request(app).put("/api/users/me/consents").set("Authorization", auth).send({ policyVersion: POLICY, terms: true });
    const res = await request(app).put("/api/users/me").set("Authorization", auth).send({ displayName: "Alice" });
    expect(res.status).toBe(200);
  });
});
