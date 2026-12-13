import type { EventPublisher, UserDeletedData } from "../src/events/publisher";
import type { GuestAccount, KeycloakClient } from "../src/keycloak/admin";

export class FakePublisher implements EventPublisher {
  published: { eventId: string; data: UserDeletedData }[] = [];
  failures = 0; // how many calls should fail before succeeding

  async publishUserDeleted(eventId: string, data: UserDeletedData): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("broker unavailable");
    }
    this.published.push({ eventId, data });
  }
  async close(): Promise<void> {}
}

export class FakeKeycloak implements KeycloakClient {
  created: string[] = [];
  deleted: string[] = [];
  oldGuests: string[] = [];
  failCreate = false;
  failDelete = 0;
  lastCutoff: Date | null = null;

  async createGuest(nickname: string): Promise<GuestAccount> {
    if (this.failCreate) throw new Error("keycloak down");
    const n = this.created.length + 1;
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    this.created.push(id);
    return { id, username: `guest-${n}`, nickname, accessToken: `token-${n}`, expiresIn: 7200 };
  }
  async deleteUser(userId: string): Promise<void> {
    if (this.failDelete > 0) {
      this.failDelete -= 1;
      throw new Error("keycloak down");
    }
    this.deleted.push(userId);
  }
  async listGuestsCreatedBefore(cutoff: Date): Promise<string[]> {
    this.lastCutoff = cutoff;
    return [...this.oldGuests];
  }
}
