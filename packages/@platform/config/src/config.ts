import { z } from 'zod';

// =============================================================================
// Environment Config — Validated with Zod
// If any required var is missing, process crashes at startup with clear error.
// Never use process.env.X directly elsewhere — always import from this module.
// =============================================================================

const envSchema = z.object({
  // ─── Runtime ──────────────────────────────────────────────────────────────
  NODE_ENV: z
    .enum(['development', 'staging', 'production'])
    .default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
  SERVICE_NAME: z.string().min(1).default('ai-platform'),
  PORT: z.coerce.number().int().positive().default(3000),

  // ─── Jira ─────────────────────────────────────────────────────────────────
  JIRA_BASE_URL: z.string().url(),
  JIRA_API_TOKEN: z.string().min(1),
  JIRA_USER_EMAIL: z.string().email(),
  JIRA_DEFAULT_PROJECT: z.string().default('ENG'),

  // ─── Slack ────────────────────────────────────────────────────────────────
  SLACK_BOT_TOKEN: z.string().startsWith('xoxb-'),
  SLACK_SIGNING_SECRET: z.string().min(1),
  SLACK_APP_TOKEN: z.string().startsWith('xapp-').optional(),

  // ─── AI ───────────────────────────────────────────────────────────────────
  ANTHROPIC_API_KEY: z.string().startsWith('sk-ant-'),

  // ─── Infrastructure ───────────────────────────────────────────────────────
  REDIS_URL: z.string().url(),
  KAFKA_BROKERS: z.string().min(1), // comma-separated e.g. "host1:9092,host2:9092"
  DATABASE_URL: z.string().url(),

  // ─── Optional: Observability ──────────────────────────────────────────────
  DATADOG_API_KEY: z.string().optional(),
  SENTRY_DSN: z.string().url().optional(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
});

export type AppConfig = z.infer<typeof envSchema>;

function loadConfig(): AppConfig {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const missing = result.error.issues
      .map((i) => `  • ${i.path.join('.')}: ${i.message}`)
      .join('\n');

    console.error(
      `\n❌ Invalid environment configuration:\n${missing}\n\nCopy .env.example to .env and fill in the values.\n`,
    );
    process.exit(1);
  }

  return result.data;
}

// Singleton — loaded once on first import
export const config = loadConfig();

// Convenience helpers
export const isDev = config.NODE_ENV === 'development';
export const isProd = config.NODE_ENV === 'production';
export const isStaging = config.NODE_ENV === 'staging';

// Kafka brokers as array
export const kafkaBrokers = config.KAFKA_BROKERS.split(',').map((b) => b.trim());
