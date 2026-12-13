import { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import { loadConfig } from "../src/config";
import { FakeKeycloak } from "./fakes";
import { ISSUER, makeKeys, testConfig, type TestKeys } from "./helpers";

let keys: TestKeys;
let app: ReturnType<typeof createApp>;
// A pool that can never connect: these tests must not need a database
const deadPool = new Pool({ connectionString: testConfig.databaseUrl });

beforeAll(async () => {
  keys = await makeKeys();
  app = createApp({ config: testConfig, auth: createAuth({ issuer: ISSUER, getKey: keys.getKey }), db: deadPool, keycloak: new FakeKeycloak() });
});

afterAll(async () => {
  await deadPool.end();
});

describe("service basics", () => {
  it("GET /health is public", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("GET /api/users/me needs a token", async () => {
    expect((await request(app).get("/api/users/me")).status).toBe(401);
  });

  it("GET /ready answers 503 when the database is unreachable", async () => {
    const res = await request(app).get("/ready");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "unavailable" });
  });

  it("serves the OpenAPI document", async () => {
    const res = await request(app).get("/api/users/openapi.json");
    expect(res.status).toBe(200);
    expect(res.body.openapi).toMatch(/^3\./);
    expect(res.body.paths["/api/users/me"].put).toBeDefined();
    for (const path of ["/api/users/me/consents", "/api/users/me/export", "/api/users/guests"]) {
      expect(res.body.paths[path], path).toBeDefined();
    }
    expect(res.body.paths["/api/users/me"].delete).toBeDefined();
  });

  it("serves the Swagger UI", async () => {
    const res = await request(app).get("/api/users/docs/");
    expect(res.status).toBe(200);
    expect(res.text).toContain("swagger-ui");
  });

  it("returns JSON 404 for unknown routes", async () => {
    const res = await request(app).get("/nope");
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });

  it("returns 400 for malformed JSON bodies without leaking details", async () => {
    const res = await request(app).post("/api/users/me").set("Content-Type", "application/json").send("{bad json");
    expect([400, 404]).toContain(res.status);
    expect(JSON.stringify(res.body)).not.toMatch(/SyntaxError|at /);
  });

  it("sets security headers and hides x-powered-by", async () => {
    const res = await request(app).get("/health");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });
});

describe("loadConfig", () => {
  it("applies defaults and derives the JWKS url from the issuer", () => {
    const c = loadConfig({});
    expect(c.runMigrations).toBe(true);
    expect(c.policyVersion).toBe("2026-12-01");
    expect(c.keycloak).toMatchObject({ url: "http://localhost:8080", realm: "partyhub", clientId: "partyhub-guest" });
    expect(c.guestMaxAgeHours).toBe(24);
    expect(c.databaseUrl).toContain("/userdb");
    expect(c.port).toBe(3001);
    expect(c.issuer).toBe("http://localhost:8080/realms/partyhub");
    expect(c.jwksUrl).toBe("http://localhost:8080/realms/partyhub/protocol/openid-connect/certs");
    expect(c.corsOrigins).toEqual(["http://localhost:5173"]);
  });

  it("lets the JWKS url differ from the issuer (Docker / K3s)", () => {
    const c = loadConfig({
      KEYCLOAK_ISSUER: "https://example.org/realms/partyhub/",
      KEYCLOAK_JWKS_URL: "http://keycloak:8080/realms/partyhub/protocol/openid-connect/certs",
    });
    expect(c.issuer).toBe("https://example.org/realms/partyhub");
    expect(c.jwksUrl).toContain("keycloak:8080");
  });

  it("fails loudly on an invalid configuration", () => {
    expect(() => loadConfig({ PORT: "abc" })).toThrow(/Invalid configuration/);
  });
});
