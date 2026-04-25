import { Kafka, type Producer, type ProducerRecord, CompressionTypes } from 'kafkajs';
import { v4 as uuidv4 } from 'uuid';
import { logger, config, kafkaBrokers } from '@platform/config';
import type { PlatformEventMap, PlatformEventTopic, PlatformEvent } from '@platform/types';

// =============================================================================
// Typed Kafka Producer
// Usage:
//   const producer = new TypedProducer('event-gateway');
//   await producer.connect();
//   await producer.send('slack.mention', { userId: '...', text: '...' });
// =============================================================================

export class TypedProducer {
  private readonly kafka: Kafka;
  private producer: Producer | null = null;
  private readonly log = logger.child({ module: 'TypedProducer' });

  constructor(private readonly sourceService: string) {
    this.kafka = new Kafka({
      clientId: `${config.SERVICE_NAME}-producer`,
      brokers: kafkaBrokers,
      retry: {
        initialRetryTime: 300,
        retries: 8,
      },
    });
  }

  async connect(): Promise<void> {
    this.producer = this.kafka.producer({
      allowAutoTopicCreation: false,
      idempotent: true, // Exactly-once semantics
      maxInFlightRequests: 5,
    });

    await this.producer.connect();
    this.log.info('Kafka producer connected');

    // Graceful shutdown
    const shutdown = async () => {
      await this.disconnect();
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }

  async send<T extends PlatformEventTopic>(
    topic: T,
    payload: PlatformEventMap[T],
    opts: { key?: string; headers?: Record<string, string> } = {},
  ): Promise<void> {
    if (!this.producer) throw new Error('Producer not connected. Call connect() first.');

    const event: PlatformEvent<T> = {
      eventId: uuidv4(),
      timestamp: new Date().toISOString(),
      sourceService: this.sourceService,
      type: topic,
      payload,
    };

    const record: ProducerRecord = {
      topic,
      compression: CompressionTypes.GZIP,
      messages: [
        {
          key: opts.key ?? event.eventId,
          value: JSON.stringify(event),
          headers: {
            'event-id': event.eventId,
            'source-service': this.sourceService,
            'event-type': topic,
            ...opts.headers,
          },
          timestamp: Date.now().toString(),
        },
      ],
    };

    await this.producer.send(record);

    this.log.debug(
      { topic, eventId: event.eventId, key: opts.key },
      'Event published to Kafka',
    );
  }

  async disconnect(): Promise<void> {
    if (this.producer) {
      await this.producer.disconnect();
      this.producer = null;
      this.log.info('Kafka producer disconnected');
    }
  }
}
