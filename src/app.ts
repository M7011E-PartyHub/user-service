import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import type { Pool } from "pg";
import swaggerUi from "swagger-ui-express";
import type { Auth } from "./auth";
import type { Config } from "./config";
import { buildOpenApi } from "./openapi";
import type { KeycloakClient } from "./keycloak/admin";
import { consentRouter } from "./routes/consent";
import { friendsRouter } from "./routes/friends";
import { guestsRouter } from "./routes/guests";
import { privacyRouter } from "./routes/privacy";
import { profileRouter } from "./routes/profile";

export const API_PREFIX = "/api/users";

export interface AppDeps {
  config: Config;
  auth: Auth;
  db: Pool;
  keycloak: KeycloakClient;
}

export function createApp(deps: AppDeps): express.Express {
  const { config, auth, db, keycloak } = deps;
  const app = express();
  app.disable("x-powered-by");
  // Traefik is the only proxy in front of the service
  app.set("trust proxy", 1);

  // Swagger UI needs inline scripts/styles, so it gets its own relaxed helmet config
  const spec = buildOpenApi();
  app.get(`${API_PREFIX}/openapi.json`, (_req, res) => {
    res.json(spec);
  });
  app.use(
    `${API_PREFIX}/docs`,
    helmet({ contentSecurityPolicy: false }),
    swaggerUi.serve,
    swaggerUi.setup(spec, { customSiteTitle: "PartyHub User service" }),
  );

  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: "10kb" }));

  // Liveness: the process is up. Readiness: it can reach its database.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.get("/ready", async (_req, res) => {
    try {
      await db.query("SELECT 1");
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });

  app.use(
    API_PREFIX,
    guestsRouter(keycloak, config.guestRateLimitPerMinute),
    profileRouter(auth, db),
    consentRouter(auth, db, config.policyVersion),
    friendsRouter(auth, db),
    privacyRouter(auth, db),
  );

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found", message: "Route not found" });
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : 500;
    if (status >= 500) {
      console.error("Unhandled error:", err);
      res.status(500).json({ error: "internal_error", message: "Something went wrong" });
      return;
    }
    // e.g. malformed JSON body or payload too large
    res.status(status).json({ error: "bad_request", message: "Invalid request" });
  });

  return app;
}
