import request from "supertest";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import { FakeKeycloak } from "./fakes";
import { ISSUER, makeKeys, testConfig } from "./helpers";

// Guest creation never touches the database, so these tests run without Postgres
const deadPool = new Pool({ connectionString: testConfig.databaseUrl });
afterAll(async () => {
  await deadPool.end();
});

async function build(keycloak: FakeKeycloak, limit = 5) {
  const keys = await makeKeys();
  return createApp({
    config: { ...testConfig, guestRateLimitPerMinute: limit },
    auth: createAuth({ issuer: ISSUER, getKey: keys.getKey }),
    db: deadPool,
    keycloak,
  });
}

describe("POST /api/users/guests", () => {
  let keycloak: FakeKeycloak;
  let app: Awaited<ReturnType<typeof build>>;
  beforeAll(async () => {
    keycloak = new FakeKeycloak();
    app = await build(keycloak, 100);
  });

  it("creates a guest without any credentials and returns a short-lived token", async () => {
    const res = await request(app).post("/api/users/guests").send({ nickname: "  Pizza   Lover " });
    expect(res.status).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toMatchObject({ tokenType: "Bearer", expiresIn: 7200, guest: { nickname: "Pizza Lover" } });
    expect(res.body.accessToken).toMatch(/^token-/);
    expect(res.body.guest.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("works with no body at all and uses the nickname 'Guest'", async () => {
    const res = await request(app).post("/api/users/guests");
    expect(res.status).toBe(201);
    expect(res.body.guest.nickname).toBe("Guest");
  });

  it("rejects markup in the nickname (XSS)", async () => {
    const res = await request(app).post("/api/users/guests").send({ nickname: "<img src=x onerror=alert(1)>" });
    expect(res.status).toBe(400);
    expect(res.body.details[0].field).toBe("nickname");
  });

  it("rejects unknown fields (e.g. trying to ask for a role)", async () => {
    const res = await request(app).post("/api/users/guests").send({ nickname: "Sneaky", roles: ["admin"] });
    expect(res.status).toBe(400);
  });

  it("answers 502 without leaking details when Keycloak is down", async () => {
    keycloak.failCreate = true;
    const res = await request(app).post("/api/users/guests").send({});
    keycloak.failCreate = false;
    expect(res.status).toBe(502);
    expect(res.body.error).toBe("guest_unavailable");
    expect(JSON.stringify(res.body)).not.toMatch(/keycloak down/);
  });

  it("limits how many guests one address can create per minute (429)", async () => {
    const limited = await build(new FakeKeycloak(), 3);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await request(limited).post("/api/users/guests").send({})).status);
    expect(statuses).toEqual([201, 201, 201, 429, 429]);
  });
});
