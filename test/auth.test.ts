import express from "express";
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "../src/auth";
import { ISSUER, makeKeys, type TestKeys } from "./helpers";

let keys: TestKeys;
let app: express.Express;

beforeAll(async () => {
  keys = await makeKeys();
  const auth = createAuth({ issuer: ISSUER, getKey: keys.getKey });
  app = express();
  app.get("/who", auth.authenticate, (req, res) => res.json(req.user));
  app.get("/host-only", auth.authenticate, auth.requireRole("host", "admin"), (_req, res) => res.json({ ok: true }));
  app.get("/no-guests", auth.authenticate, auth.denyRole("guest"), (_req, res) => res.json({ ok: true }));
});

describe("authenticate", () => {
  it("rejects a request without a token (401)", async () => {
    const res = await request(app).get("/who");
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain("Bearer");
    expect(res.body.error).toBe("unauthorized");
  });

  it("rejects garbage in the Authorization header (401)", async () => {
    const res = await request(app).get("/who").set("Authorization", "Bearer not-a-jwt");
    expect(res.status).toBe(401);
  });

  it("rejects a header that is not a Bearer token (401)", async () => {
    const res = await request(app).get("/who").set("Authorization", "Basic YWxpY2U6cGFzcw==");
    expect(res.status).toBe(401);
  });

  it("rejects an expired token (401)", async () => {
    const token = await keys.sign({ expiresIn: -60 });
    const res = await request(app).get("/who").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it("rejects a token from another issuer (401)", async () => {
    const token = await keys.sign({ issuer: "http://evil.example/realms/partyhub" });
    const res = await request(app).get("/who").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it("rejects a token signed with an unknown key (401)", async () => {
    const token = await keys.sign({ wrongKey: true });
    const res = await request(app).get("/who").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it("accepts a valid token and exposes id, username and roles", async () => {
    const token = await keys.sign({ sub: "22222222-2222-4222-8222-222222222222", username: "bob", roles: ["player", "host"] });
    const res = await request(app).get("/who").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: "22222222-2222-4222-8222-222222222222", username: "bob", roles: ["player", "host"] });
  });
});

describe("requireRole", () => {
  it("returns 403 when the user lacks every allowed role", async () => {
    const token = await keys.sign({ roles: ["player"] });
    const res = await request(app).get("/host-only").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("forbidden");
  });

  it("lets through a user with one of the allowed roles", async () => {
    const token = await keys.sign({ roles: ["player", "host"] });
    const res = await request(app).get("/host-only").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
  });

  it("returns 401 (not 403) when there is no token at all", async () => {
    const res = await request(app).get("/host-only");
    expect(res.status).toBe(401);
  });
});

describe("denyRole", () => {
  it("blocks users that have a denied role (403)", async () => {
    const token = await keys.sign({ roles: ["guest"] });
    const res = await request(app).get("/no-guests").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it("lets everybody else through", async () => {
    const token = await keys.sign({ roles: ["player"] });
    const res = await request(app).get("/no-guests").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
  });
});
