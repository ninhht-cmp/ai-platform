import pino from 'pino';
import { config } from './config.js';

// =============================================================================
// Structured Logger — Pino
// Produces JSON logs in production, pretty-prints in development.
// Usage: import { logger } from '@platform/config'
//        logger.info({ issueKey, userId }, 'Created Jira issue')
// =============================================================================

export const logger = pino({
  name: config.SERVICE_NAME,
  level: config.LOG_LEVEL,
  ...(config.NODE_ENV === 'development'
    ? {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'HH:MM:ss',
            ignore: 'pid,hostname',
          },
        },
      }
    : {
        // Production: structured JSON for Datadog/ELK ingestion
        formatters: {
          level: (label: string) => ({ level: label }),
        },
        timestamp: pino.stdTimeFunctions.isoTime,
        serializers: {
          err: pino.stdSerializers.err,
          error: pino.stdSerializers.err,
        },
      }),
});

// Create child logger with service context
export function createLogger(context: Record<string, unknown>) {
  return logger.child(context);
}
