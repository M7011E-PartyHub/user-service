import { randomBytes } from "node:crypto";

export interface KeycloakAdminConfig {
  /** Base URL of Keycloak as seen from the service (e.g. http://keycloak:8080) */
  url: string;
  realm: string;
  /** Confidential client with a service account (partyhub-guest) */
  clientId: string;
  clientSecret: string;
}

export interface GuestAccount {
  id: string;
  username: string;
  nickname: string;
  accessToken: string;
  expiresIn: number;
}

/** What the rest of the service needs from Keycloak (fakes implement this in the tests) */
export interface KeycloakClient {
  createGuest(nickname: string): Promise<GuestAccount>;
  /** Deleting an account that does not exist is not an error */
  deleteUser(userId: string): Promise<void>;
  listGuestsCreatedBefore(cutoff: Date): Promise<string[]>;
}

const TIMEOUT_MS = 8_000;

interface RoleRepresentation {
  id: string;
  name: string;
}

export class KeycloakAdmin implements KeycloakClient {
  private cached: { token: string; expiresAt: number } | null = null;

  constructor(private readonly cfg: KeycloakAdminConfig) {}

  private get realmUrl(): string {
    return `${this.cfg.url}/realms/${encodeURIComponent(this.cfg.realm)}`;
  }
  private get adminUrl(): string {
    return `${this.cfg.url}/admin/realms/${encodeURIComponent(this.cfg.realm)}`;
  }

  private async tokenRequest(form: Record<string, string>): Promise<{ access_token: string; expires_in: number }> {
    const res = await fetch(`${this.realmUrl}/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, ...form }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Keycloak token request failed (HTTP ${res.status})`);
    return (await res.json()) as { access_token: string; expires_in: number };
  }

  private async serviceToken(): Promise<string> {
    if (this.cached && this.cached.expiresAt > Date.now() + 30_000) return this.cached.token;
    const t = await this.tokenRequest({ grant_type: "client_credentials" });
    this.cached = { token: t.access_token, expiresAt: Date.now() + t.expires_in * 1000 };
    return t.access_token;
  }

  private async admin(method: string, path: string, body?: unknown): Promise<Response> {
    const send = async (): Promise<Response> =>
      fetch(`${this.adminUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${await this.serviceToken()}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    let res = await send();
    if (res.status === 401) {
      this.cached = null; // the cached token may have been revoked: get a new one once
      res = await send();
    }
    return res;
  }

  private async getRole(name: string): Promise<RoleRepresentation> {
    const res = await this.admin("GET", `/roles/${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error(`Keycloak role "${name}" not available (HTTP ${res.status})`);
    return (await res.json()) as RoleRepresentation;
  }

  async createGuest(nickname: string): Promise<GuestAccount> {
    const username = `guest-${randomBytes(5).toString("hex")}`;
    const password = randomBytes(24).toString("base64url");

    // Keycloak refuses direct logins for accounts with missing profile fields, so the guest gets
    // placeholder values (the .invalid domain can never receive mail). No personal data is stored.
    const created = await this.admin("POST", "/users", {
      username,
      enabled: true,
      emailVerified: true,
      email: `${username}@guest.invalid`,
      firstName: nickname,
      lastName: "Guest",
      credentials: [{ type: "password", value: password, temporary: false }],
    });
    if (created.status !== 201) throw new Error(`Keycloak could not create the guest (HTTP ${created.status})`);
    const id = (created.headers.get("Location") ?? "").replace(/\/+$/, "").split("/").pop();
    if (!id) throw new Error("Keycloak did not return the id of the new guest");

    try {
      const guestRole = await this.getRole("guest");
      const defaultRole = await this.getRole(`default-roles-${this.cfg.realm}`);
      // A guest only has the "guest" role: remove the default roles (player, ...) every new user gets
      const added = await this.admin("POST", `/users/${id}/role-mappings/realm`, [guestRole]);
      if (!added.ok) throw new Error(`Could not give the guest role (HTTP ${added.status})`);
      const removed = await this.admin("DELETE", `/users/${id}/role-mappings/realm`, [defaultRole]);
      if (!removed.ok) throw new Error(`Could not remove the default roles (HTTP ${removed.status})`);

      const token = await this.tokenRequest({ grant_type: "password", username, password });
      return { id, username, nickname, accessToken: token.access_token, expiresIn: token.expires_in };
    } catch (err) {
      await this.deleteUser(id).catch(() => undefined); // do not leave half-created accounts behind
      throw err;
    }
  }

  async deleteUser(userId: string): Promise<void> {
    const res = await this.admin("DELETE", `/users/${encodeURIComponent(userId)}`);
    if (res.status !== 204 && res.status !== 404) {
      throw new Error(`Keycloak could not delete the user (HTTP ${res.status})`);
    }
  }

  async listGuestsCreatedBefore(cutoff: Date): Promise<string[]> {
    const ids: string[] = [];
    const page = 100;
    for (let first = 0; ; first += page) {
      const res = await this.admin("GET", `/roles/guest/users?first=${first}&max=${page}`);
      if (!res.ok) throw new Error(`Keycloak could not list guests (HTTP ${res.status})`);
      const users = (await res.json()) as { id: string; createdTimestamp?: number }[];
      for (const u of users) {
        if (typeof u.createdTimestamp === "number" && u.createdTimestamp < cutoff.getTime()) ids.push(u.id);
      }
      if (users.length < page) break;
    }
    return ids;
  }
}
