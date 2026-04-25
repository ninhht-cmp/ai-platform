import { Kafka, type Consumer, type EachMessagePayload } from 'kafkajs';
import { logger, config, kafkaBrokers } from '@platform/config';
import type { PlatformEvent, PlatformEventTopic, PlatformEventMap } from '@platform/types';

// =============================================================================
// Typed Kafka Consumer
// Usage:
//   const consumer = new TypedConsumer('ai-engine-group');
//   await consumer.connect();
//   consumer.on('slack.mention', async (event) => { ... });
//   await consumer.subscribe(['slack.mention', 'slack.reaction_added']);
//   await consumer.run();
// =============================================================================

type EventHandler<T extends PlatformEventTopic> = (
  event: PlatformEvent<T>,
  raw: EachMessagePayload,
) => Promise<void>;

export class TypedConsumer {
  private readonly kafka: Kafka;
  private consumer: Consumer | null = null;
  private readonly handlers = new Map<string, EventHandler<PlatformEventTopic>>();
  private readonly log = logger.child({ module: 'TypedConsumer' });

  constructor(
    private readonly groupId: string,
    private readonly opts: { fromBeginning?: boolean; sessionTimeout?: number } = {},
  ) {
    this.kafka = new Kafka({
      clientId: `${config.SERVICE_NAME}-consumer-${groupId}`,
      brokers: kafkaBrokers,
      retry: { initialRetryTime: 300, retries: 8 },
    });
  }

  async connect(): Promise<void> {
    this.consumer = this.kafka.consumer({
      groupId: this.groupId,
      sessionTimeout: this.opts.sessionTimeout ?? 30_000,
      heartbeatInterval: 3_000,
      maxBytesPerPartition: 1_048_576, // 1MB
    });

    await this.consumer.connect();
    this.log.info({ groupId: this.groupId }, 'Kafka consumer connected');

    const shutdown = async () => {
      await this.disconnect();
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }

  on<T extends PlatformEventTopic>(topic: T, handler: EventHandler<T>): this {
    this.handlers.set(topic, handler as EventHandler<PlatformEventTopic>);
    return this;
  }

  async subscribe(topics: PlatformEventTopic[]): Promise<void> {
    if (!this.consumer) throw new Error('Consumer not connected');
    await this.consumer.subscribe({
      topics,
      fromBeginning: this.opts.fromBeginning ?? false,
    });
    this.log.info({ topics }, 'Subscribed to topics');
  }

  async run(): Promise<void> {
    if (!this.consumer) throw new Error('Consumer not connected');

    await this.consumer.run({
      eachMessage: async (rawMsg) => {
        const { topic, partition, message } = rawMsg;

        if (!message.value) {
          this.log.warn({ topic, partition }, 'Received empty message, skipping');
          return;
        }

        let event: PlatformEvent;
        try {
          event = JSON.parse(message.value.toString()) as PlatformEvent;
        } catch (err) {
          this.log.error({ topic, err }, 'Failed to parse Kafka message');
          return; // Don't retry parse failures — dead letter queue in production
        }

        const handler = this.handlers.get(topic);
        if (!handler) {
          this.log.warn({ topic }, 'No handler registered for topic');
          return;
        }

        const startTime = Date.now();
        try {
          await handler(event, rawMsg);
          this.log.debug(
            { topic, eventId: event.eventId, durationMs: Date.now() - startTime },
            'Event processed successfully',
          );
        } catch (err) {
          this.log.error(
            { topic, eventId: event.eventId, err, durationMs: Date.now() - startTime },
            'Event handler failed',
          );
          // Re-throw so Kafka retries with backoff
          throw err;
        }
      },
    });
  }

  async disconnect(): Promise<void> {
    if (this.consumer) {
      await this.consumer.disconnect();
      this.consumer = null;
      this.log.info('Kafka consumer disconnected');
    }
  }
}
