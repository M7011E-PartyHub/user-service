// End-to-end checks against the REAL Keycloak, RabbitMQ and PostgreSQL of deploy/local.
// Skipped unless E2E=1:   E2E=1 TEST_DATABASE_URL=... npm test -- e2e
import { randomUUID } from "node:crypto";
import * as amqp from "amqplib";
import { createRemoteJWKSet } from "jose";
import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import { loadConfig } from "../src/config";
import { EXCHANGE_NAME, AmqpEventPublisher } from "../src/events/publisher";
import { KeycloakAdmin } from "../src/keycloak/admin";
import { runOutboxOnce } from "../src/outbox";
import { createTestPool, hasDb } from "./db";

const enabled = process.env.E2E === "1" && hasDb;
const KC = process.env.KEYCLOAK_URL ?? "http://localhost:8080";
const RABBIT = process.env.RABBITMQ_URL ?? "amqp://partyhub:change-me-local@localhost:5672";
const ADMIN_USER = process.env.KEYCLOAK_ADMIN ?? "admin";
const ADMIN_PASS = process.env.KEYCLOAK_ADMIN_PASSWORD ?? "admin";

function claims(token: string): Record<string, any> {
  const p = token.split(".")[1]!;
  return JSON.parse(Buffer.from(p, "base64url").toString());
}

async function masterToken(): Promise<string> {
  const res = await fetch(`${KC}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: ADMIN_USER, password: ADMIN_PASS }),
  });
  return ((await res.json()) as { access_token: string }).access_token;
}

describe.skipIf(!enabled)("end to end with Keycloak, RabbitMQ and PostgreSQL", () => {
  let pool: Pool;
  let app: ReturnType<typeof createApp>;
  let keycloak: KeycloakAdmin;
  let publisher: AmqpEventPublisher;
  // KEYCLOAK_URL is how THIS process reaches Keycloak (e.g. http://keycloak:8080 inside the compose network);
  // tokens always carry the issuer fixed by the realm (frontendUrl), so the keys are fetched from KEYCLOAK_URL too.
  const config = loadConfig({
    KEYCLOAK_URL: KC,
    KEYCLOAK_JWKS_URL: `${KC}/realms/partyhub/protocol/openid-connect/certs`,
    RABBITMQ_URL: RABBIT,
    GUEST_RATE_LIMIT_PER_MINUTE: "100",
  });

  beforeAll(() => {
    pool = createTestPool();
    keycloak = new KeycloakAdmin(config.keycloak);
    publisher = new AmqpEventPublisher(config.rabbitmqUrl);
    const auth = createAuth({ issuer: config.issuer, getKey: createRemoteJWKSet(new URL(config.jwksUrl)) });
    app = createApp({ config, auth, db: pool, keycloak });
  });
  afterAll(async () => {
    await publisher.close();
    await pool.end();
  });

  it("creates a real guest: only the guest role, a 2 h token, the nickname, and the API accepts it", async () => {
    const res = await request(app).post("/api/users/guests").send({ nickname: "E2E Guest" });
    expect(res.status).toBe(201);
    const token = res.body.accessToken as string;
    const c = claims(token);
    expect(c.iss).toBe(config.issuer);
    expect(c.realm_access.roles).toEqual(["guest"]);
    expect(c.given_name).toBe("E2E Guest");
    expect(c.exp - c.iat).toBe(7200);
    expect(res.body.expiresIn).toBe(7200);

    const me = await request(app).get("/api/users/me").set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ id: res.body.guest.id, guest: true, profile: null });
    expect((await request(app).put("/api/users/me").set("Authorization", `Bearer ${token}`).send({ displayName: "Nope" })).status).toBe(403);

    // clean up: the guest leaves, the worker removes it from Keycloak
    await request(app).delete("/api/users/me").set("Authorization", `Bearer ${token}`);
    await runOutboxOnce({ db: pool, publisher, keycloak });
    const again = await fetch(`${KC}/realms/partyhub/protocol/openid-connect/token`, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "password", client_id: "partyhub-guest", client_secret: config.keycloak.clientSecret, username: res.body.guest.username, password: "x" }),
    });
    expect(again.status).toBe(401);
  });

  it("finds old guests for the purge and deleting an unknown account is not an error", async () => {
    const guest = await keycloak.createGuest("Purge Me");
    const future = new Date(Date.now() + 60_000);
    expect(await keycloak.listGuestsCreatedBefore(future)).toContain(guest.id);
    expect(await keycloak.listGuestsCreatedBefore(new Date(Date.now() - 3_600_000))).not.toContain(guest.id);
    await keycloak.deleteUser(guest.id);
    await expect(keycloak.deleteUser(guest.id)).resolves.toBeUndefined();
    expect(await keycloak.listGuestsCreatedBefore(future)).not.toContain(guest.id);
  });

  it("publishes a confirmed user.deleted event that a consumer queue receives with the agreed envelope", async () => {
    const conn = await amqp.connect(RABBIT);
    const ch = await conn.createChannel();
    await ch.assertExchange(EXCHANGE_NAME, "topic", { durable: true });
    const { queue } = await ch.assertQueue("", { exclusive: true });
    await ch.bindQueue(queue, EXCHANGE_NAME, "user.deleted");
    try {
      const eventId = randomUUID();
      const userId = randomUUID();
      await publisher.publishUserDeleted(eventId, { userId, deletedAt: "2026-12-05T10:00:00.000Z" });
      const msg = await ch.get(queue, { noAck: true });
      expect(msg).not.toBe(false);
      if (msg === false) return;
      expect(msg.fields.routingKey).toBe("user.deleted");
      expect(msg.properties.deliveryMode).toBe(2); // persistent
      expect(JSON.parse(msg.content.toString())).toEqual({
        id: eventId,
        type: "user.deleted",
        occurredAt: "2026-12-05T10:00:00.000Z",
        version: 1,
        data: { userId, deletedAt: "2026-12-05T10:00:00.000Z" },
      });
    } finally {
      await ch.close();
      await conn.close();
    }
  });

  it("full journey of a real user: consent, profile, export, deletion, event, Keycloak account removed", async () => {
    const admin = await masterToken();
    const username = `e2e-${randomUUID().slice(0, 8)}`;
    const password = `Pw-${randomUUID()}`;
    const created = await fetch(`${KC}/admin/realms/partyhub/users`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" },
      body: JSON.stringify({ username, enabled: true, email: `${username}@example.com`, emailVerified: true, firstName: "E2E", lastName: "User", credentials: [{ type: "password", value: password, temporary: false }] }),
    });
    expect(created.status).toBe(201);
    const userId = created.headers.get("Location")!.split("/").pop()!;

    const login = async () =>
      fetch(`${KC}/realms/partyhub/protocol/openid-connect/token`, {
        method: "POST",
        body: new URLSearchParams({ grant_type: "password", client_id: "partyhub-web", username, password }),
      });
    const token = ((await (await login()).json()) as { access_token: string }).access_token;
    const auth = `Bearer ${token}`;

    const conn = await amqp.connect(RABBIT);
    const ch = await conn.createChannel();
    await ch.assertExchange(EXCHANGE_NAME, "topic", { durable: true });
    const { queue } = await ch.assertQueue("", { exclusive: true });
    await ch.bindQueue(queue, EXCHANGE_NAME, "user.deleted");
    try {
      const policy = config.policyVersion;
      expect((await request(app).get("/api/users/me").set("Authorization", auth)).body.consent.terms).toBe(false);
      expect((await request(app).put("/api/users/me/consents").set("Authorization", auth).send({ policyVersion: policy, terms: true, statistics: true })).status).toBe(200);
      expect((await request(app).put("/api/users/me").set("Authorization", auth).send({ displayName: "E2E User", avatar: "rocket" })).status).toBe(200);
      const exported = await request(app).get("/api/users/me/export").set("Authorization", auth);
      expect(exported.body.profile.displayName).toBe("E2E User");
      expect(exported.body.account.id).toBe(userId);

      expect((await request(app).delete("/api/users/me").set("Authorization", auth)).status).toBe(202);
      expect((await pool.query("SELECT 1 FROM users WHERE id = $1", [userId])).rowCount).toBe(0);
      expect((await request(app).get("/api/users/me").set("Authorization", auth)).status).toBe(401); // tombstone

      expect(await runOutboxOnce({ db: pool, publisher, keycloak })).toBe(2);
      const msg = await ch.get(queue, { noAck: true });
      expect(msg).not.toBe(false);
      if (msg !== false) expect(JSON.parse(msg.content.toString()).data.userId).toBe(userId);
      expect((await login()).status).toBe(401); // the Keycloak account is gone
      expect((await pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n).toBe(0);
    } finally {
      await ch.close();
      await conn.close();
    }
  });
});
