import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  KEYCLOAK_ISSUER: z.url().default("http://localhost:8080/realms/partyhub"),
  KEYCLOAK_JWKS_URL: z.url().optional(),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  DATABASE_URL: z.string().min(1).default("postgres://partyhub:change-me-local@localhost:5432/userdb"),
  RUN_MIGRATIONS: z.enum(["true", "false"]).default("true"),
});

export interface Config {
  port: number;
  issuer: string;
  jwksUrl: string;
  corsOrigins: string[];
  databaseUrl: string;
  runMigrations: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const issuer = e.KEYCLOAK_ISSUER.replace(/\/+$/, "");
  return {
    port: e.PORT,
    issuer,
    jwksUrl: e.KEYCLOAK_JWKS_URL ?? `${issuer}/protocol/openid-connect/certs`,
    corsOrigins: e.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean),
    databaseUrl: e.DATABASE_URL,
    runMigrations: e.RUN_MIGRATIONS === "true",
  };
}
