import { createRemoteJWKSet } from "jose";
import { createApp } from "./app";
import { createAuth } from "./auth";
import { loadConfig } from "./config";
import { runMigrations } from "./db/migrate";
import { createPool } from "./db/pool";
import { AmqpEventPublisher } from "./events/publisher";
import { KeycloakAdmin } from "./keycloak/admin";
import { startBackgroundJobs } from "./outbox";

async function main(): Promise<void> {
  const config = loadConfig();

  if (config.runMigrations) {
    const applied = await runMigrations(config.databaseUrl);
    console.log(`database migrations: ${applied} applied`);
  }

  const pool = createPool(config.databaseUrl);
  const auth = createAuth({
    issuer: config.issuer,
    getKey: createRemoteJWKSet(new URL(config.jwksUrl)),
  });
  const keycloak = new KeycloakAdmin(config.keycloak);
  const publisher = new AmqpEventPublisher(config.rabbitmqUrl);
  const app = createApp({ config, auth, db: pool, keycloak });

  const jobs = startBackgroundJobs(
    { db: pool, publisher, keycloak },
    { intervalMs: config.outboxIntervalMs, guestMaxAgeHours: config.guestMaxAgeHours },
  );

  const server = app.listen(config.port, () => {
    console.log(`user-service listening on :${config.port} (issuer ${config.issuer})`);
  });

  const shutdown = (signal: string): void => {
    console.log(`${signal} received, shutting down`);
    jobs.stop();
    server.close(() => {
      void Promise.allSettled([publisher.close(), pool.end()]).finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
