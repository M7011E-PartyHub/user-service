import { createRemoteJWKSet } from "jose";
import { createApp } from "./app";
import { createAuth } from "./auth";
import { loadConfig } from "./config";

const config = loadConfig();
const auth = createAuth({
  issuer: config.issuer,
  getKey: createRemoteJWKSet(new URL(config.jwksUrl)),
});
const app = createApp({ config, auth });

const server = app.listen(config.port, () => {
  console.log(`user-service listening on :${config.port} (issuer ${config.issuer})`);
});

function shutdown(signal: string): void {
  console.log(`${signal} received, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
