import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from "jose";
import type { Config } from "../src/config";

export const ISSUER = "http://localhost:8080/realms/partyhub";

export interface TestKeys {
  getKey: JWTVerifyGetKey;
  sign(options?: SignOptions): Promise<string>;
}

export interface SignOptions {
  sub?: string;
  username?: string;
  roles?: string[];
  issuer?: string;
  /** seconds from now (negative = already expired) */
  expiresIn?: number;
  /** sign with a different key than the one published in the JWKS */
  wrongKey?: boolean;
}

export const ALICE_ID = "11111111-1111-4111-8111-111111111111";
export const BOB_ID = "22222222-2222-4222-8222-222222222222";

export async function makeKeys(): Promise<TestKeys> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
  const getKey = createLocalJWKSet({ keys: [jwk] });

  return {
    getKey,
    async sign(o: SignOptions = {}) {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({
        preferred_username: o.username ?? "alice",
        realm_access: { roles: o.roles ?? ["player"] },
      })
        .setProtectedHeader({ alg: "RS256", kid: "test-key" })
        .setIssuer(o.issuer ?? ISSUER)
        .setSubject(o.sub ?? ALICE_ID)
        .setIssuedAt(now)
        .setExpirationTime(now + (o.expiresIn ?? 900))
        .sign(o.wrongKey ? other.privateKey : privateKey);
    },
  };
}

export const testConfig: Config = {
  port: 0,
  issuer: ISSUER,
  jwksUrl: `${ISSUER}/protocol/openid-connect/certs`,
  corsOrigins: ["http://localhost:5173"],
  databaseUrl: "postgres://unused:unused@127.0.0.1:1/unused",
  runMigrations: false,
  keycloak: { url: "http://127.0.0.1:1", realm: "partyhub", clientId: "partyhub-guest", clientSecret: "test" },
  rabbitmqUrl: "amqp://unused:unused@127.0.0.1:1",
  policyVersion: "2026-12-01",
  guestMaxAgeHours: 24,
  guestRateLimitPerMinute: 5,
  outboxIntervalMs: 60_000,
};
