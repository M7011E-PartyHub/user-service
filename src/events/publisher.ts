import * as amqp from "amqplib";

// Same contract as the shared @partyhub/events library (exchange, routing key and envelope),
// kept behind an interface so the library can replace this file later without touching the rest.
export const EXCHANGE_NAME = "partyhub.events";
export const ROUTING_KEYS = { USER_DELETED: "user.deleted" } as const;

export interface UserDeletedData {
  userId: string;
  deletedAt: string;
}

export interface EventPublisher {
  /** Resolves only when the broker has confirmed the message; rejects otherwise */
  publishUserDeleted(eventId: string, data: UserDeletedData): Promise<void>;
  close(): Promise<void>;
}

const CONFIRM_TIMEOUT_MS = 5_000;

export class AmqpEventPublisher implements EventPublisher {
  private connection: amqp.ChannelModel | null = null;
  private channel: amqp.ConfirmChannel | null = null;
  private connecting: Promise<amqp.ConfirmChannel> | null = null;

  constructor(
    private readonly url: string,
    private readonly exchange: string = EXCHANGE_NAME,
  ) {}

  private getChannel(): Promise<amqp.ConfirmChannel> {
    if (this.channel) return Promise.resolve(this.channel);
    this.connecting ??= this.open().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async open(): Promise<amqp.ConfirmChannel> {
    const connection = await amqp.connect(this.url);
    try {
      const channel = await connection.createConfirmChannel();
      await channel.assertExchange(this.exchange, "topic", { durable: true });
      channel.on("return", () => {
        console.warn("[events] message was not routed to any queue (is a consumer queue bound?)");
      });
      const reset = (): void => {
        this.channel = null;
        this.connection = null;
      };
      connection.on("error", (err: Error) => console.error("[events] connection error:", err.message));
      connection.on("close", reset);
      channel.on("error", (err: Error) => console.error("[events] channel error:", err.message));
      this.connection = connection;
      this.channel = channel;
      return channel;
    } catch (err) {
      await connection.close().catch(() => undefined);
      throw err;
    }
  }

  async publishUserDeleted(eventId: string, data: UserDeletedData): Promise<void> {
    const envelope = {
      id: eventId,
      type: ROUTING_KEYS.USER_DELETED,
      occurredAt: data.deletedAt,
      version: 1,
      data,
    };
    try {
      const channel = await this.getChannel();
      const confirmed = new Promise<void>((resolve, reject) => {
        channel.publish(
          this.exchange,
          ROUTING_KEYS.USER_DELETED,
          Buffer.from(JSON.stringify(envelope)),
          { persistent: true, contentType: "application/json", messageId: eventId, mandatory: true },
          (err) => (err ? reject(err) : resolve()),
        );
      });
      const timeout = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("broker confirmation timed out")), CONFIRM_TIMEOUT_MS).unref();
      });
      await Promise.race([confirmed, timeout]);
    } catch (err) {
      await this.close();
      throw err;
    }
  }

  async close(): Promise<void> {
    const connection = this.connection;
    this.channel = null;
    this.connection = null;
    await connection?.close().catch(() => undefined);
  }
}
