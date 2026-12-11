import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  KEYCLOAK_ISSUER: z.url().default("http://localhost:8080/realms/partyhub"),
  KEYCLOAK_JWKS_URL: z.url().optional(),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  DATABASE_URL: z.string().min(1).default("postgres://partyhub:change-me-local@localhost:5432/userdb"),
  RUN_MIGRATIONS: z.enum(["true", "false"]).default("true"),
  // Keycloak admin API (guest accounts and account deletion)
  KEYCLOAK_URL: z.url().default("http://localhost:8080"),
  KEYCLOAK_REALM: z.string().min(1).default("partyhub"),
  KEYCLOAK_GUEST_CLIENT_ID: z.string().min(1).default("partyhub-guest"),
  KEYCLOAK_GUEST_CLIENT_SECRET: z.string().min(1).default("dev-guest-secret-change-me"),
  // Event bus
  RABBITMQ_URL: z.string().min(1).default("amqp://partyhub:change-me-local@localhost:5672"),
  // Privacy policy
  POLICY_VERSION: z.string().min(1).max(32).default("2026-12-01"),
  GUEST_MAX_AGE_HOURS: z.coerce.number().positive().default(24),
  GUEST_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  OUTBOX_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
});

export interface Config {
  port: number;
  issuer: string;
  jwksUrl: string;
  corsOrigins: string[];
  databaseUrl: string;
  runMigrations: boolean;
  keycloak: { url: string; realm: string; clientId: string; clientSecret: string };
  rabbitmqUrl: string;
  policyVersion: string;
  guestMaxAgeHours: number;
  guestRateLimitPerMinute: number;
  outboxIntervalMs: number;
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
    keycloak: {
      url: e.KEYCLOAK_URL.replace(/\/+$/, ""),
      realm: e.KEYCLOAK_REALM,
      clientId: e.KEYCLOAK_GUEST_CLIENT_ID,
      clientSecret: e.KEYCLOAK_GUEST_CLIENT_SECRET,
    },
    rabbitmqUrl: e.RABBITMQ_URL,
    policyVersion: e.POLICY_VERSION,
    guestMaxAgeHours: e.GUEST_MAX_AGE_HOURS,
    guestRateLimitPerMinute: e.GUEST_RATE_LIMIT_PER_MINUTE,
    outboxIntervalMs: e.OUTBOX_INTERVAL_MS,
  };
}
