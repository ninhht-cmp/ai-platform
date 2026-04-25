import { CronJob } from 'cron';
import { Redis } from 'ioredis';
import { config, logger } from '@platform/config';
import { TypedProducer } from '@platform/queue';
import { createJiraClient } from '@platform/jira-client';
import { createSlackClient } from '@platform/slack-client';
import Fastify from 'fastify';

// =============================================================================
// Scheduler Service — Cron-based jobs
//
// Jobs:
//   Daily standup    — Mon-Fri 09:00 → post to #standup
//   Sprint summary   — Fri 17:00 → post to #sprint-updates
//   Blocker scan     — Every 2h → alert on stuck issues
// =============================================================================

const log = logger.child({ service: 'scheduler' });

async function bootstrap() {
  const redis = new Redis(config.REDIS_URL, { lazyConnect: true });
  await redis.connect();

  const producer = new TypedProducer('scheduler');
  await producer.connect();

  const jira = createJiraClient(redis);
  const slack = createSlackClient();

  // ─── Helper: distributed lock (only 1 scheduler instance runs each job) ──
  async function acquireLock(jobName: string, ttlSeconds: number): Promise<boolean> {
    const key = `scheduler:lock:${jobName}`;
    const result = await redis.set(key, '1', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  // ─── Job 1: Daily Standup — Mon-Fri 09:00 ─────────────────────────────────
  new CronJob(
    '0 9 * * 1-5', // 9:00 AM Monday-Friday
    async () => {
      if (!(await acquireLock('daily-standup', 3600))) return;
      log.info('daily_standup_started');

      try {
        const sprints = await jira.getActiveSprints();
        for (const sprint of sprints) {
          await producer.send('ai.summarize_request', {
            type: 'standup',
            data: { sprintId: sprint.id, sprintName: sprint.name },
            replyChannel: process.env['STANDUP_CHANNEL'] ?? '#standup',
          });
        }
        log.info({ sprintCount: sprints.length }, 'daily_standup_published');
      } catch (err) {
        log.error({ err }, 'daily_standup_failed');
      }
    },
    null,
    true,
    'Asia/Ho_Chi_Minh',
  );

  // ─── Job 2: Sprint Summary — Every Friday 17:00 ────────────────────────────
  new CronJob(
    '0 17 * * 5', // 5:00 PM Friday
    async () => {
      if (!(await acquireLock('sprint-summary', 3600))) return;
      log.info('sprint_summary_started');

      try {
        const sprints = await jira.getActiveSprints();
        for (const sprint of sprints) {
          await producer.send('ai.summarize_request', {
            type: 'sprint_summary',
            data: { sprintId: sprint.id, sprintName: sprint.name },
            replyChannel: process.env['SPRINT_CHANNEL'] ?? '#sprint-updates',
          });
        }
        log.info({ sprintCount: sprints.length }, 'sprint_summary_published');
      } catch (err) {
        log.error({ err }, 'sprint_summary_failed');
      }
    },
    null,
    true,
    'Asia/Ho_Chi_Minh',
  );

  // ─── Job 3: Blocker Scan — Every 2 hours ───────────────────────────────────
  new CronJob(
    '0 */2 * * *',
    async () => {
      if (!(await acquireLock('blocker-scan', 7200))) return;
      log.info('blocker_scan_started');

      try {
        const blockedIssues = await jira.searchJQL(
          'sprint in openSprints() AND status = Blocked ORDER BY priority DESC',
          { maxResults: 20 },
        );

        if (blockedIssues.length === 0) {
          log.info('blocker_scan_no_blockers');
          return;
        }

        // Only alert if blockers changed since last scan
        const blockerKeys = blockedIssues.map((i) => i.key).sort().join(',');
        const lastKeys = await redis.get('scheduler:last-blockers');

        if (lastKeys === blockerKeys) {
          log.debug('blocker_scan_no_change');
          return;
        }

        await redis.setex('scheduler:last-blockers', 7200, blockerKeys);

        const channel = process.env['ALERTS_CHANNEL'] ?? '#engineering';
        await slack.postMessage({
          channel,
          text: `🚫 ${blockedIssues.length} blocked issues detected`,
          blocks: slack.buildBlockerAlertBlocks(blockedIssues),
        });

        log.info({ count: blockedIssues.length, channel }, 'blocker_alert_sent');
      } catch (err) {
        log.error({ err }, 'blocker_scan_failed');
      }
    },
    null,
    true,
    'Asia/Ho_Chi_Minh',
  );

  log.info('All cron jobs registered');

  // ─── Health check server ──────────────────────────────────────────────────
  const fastify = Fastify({ logger: false });
  fastify.get('/health', async () => ({ status: 'ok', service: 'scheduler' }));
  fastify.get('/jobs', async () => ({
    jobs: ['daily-standup (Mon-Fri 09:00)', 'sprint-summary (Fri 17:00)', 'blocker-scan (every 2h)'],
    timezone: 'Asia/Ho_Chi_Minh',
  }));
  await fastify.listen({ port: config.PORT, host: '0.0.0.0' });
  log.info({ port: config.PORT }, 'scheduler started');
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Failed to start scheduler');
  process.exit(1);
});
