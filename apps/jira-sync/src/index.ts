import crypto from 'node:crypto';
import Fastify from 'fastify';
import { Redis } from 'ioredis';
import { config, logger } from '@platform/config';
import { TypedProducer, TypedConsumer } from '@platform/queue';
import { createJiraClient } from '@platform/jira-client';
import { createSlackClient } from '@platform/slack-client';
import type { JiraWebhookChangelog } from '@platform/types';

// =============================================================================
// Jira Sync Service — Entry Point
// 1. Receives Jira webhooks → publishes to Kafka
// 2. Consumes jira.issue_updated → smart notification to Slack
// =============================================================================

const log = logger.child({ service: 'jira-sync' });

async function bootstrap() {
  const redis = new Redis(config.REDIS_URL, { lazyConnect: true });
  await redis.connect();

  const producer = new TypedProducer('jira-sync');
  await producer.connect();

  const jira = createJiraClient(redis);
  const slack = createSlackClient();

  const fastify = Fastify({ logger: false });

  // ─── Jira Webhook Endpoint ────────────────────────────────────────────────
  fastify.post<{ Body: Record<string, unknown> }>(
    '/webhook/jira',
    { config: { rawBody: true } },
    async (req, reply) => {
      // Verify Jira webhook secret (if configured)
      const secret = req.headers['x-hub-signature'] as string | undefined;
      if (secret && process.env['JIRA_WEBHOOK_SECRET']) {
        const expected = crypto
          .createHmac('sha256', process.env['JIRA_WEBHOOK_SECRET'])
          .update(JSON.stringify(req.body))
          .digest('hex');
        if (`sha256=${expected}` !== secret) {
          return reply.status(401).send({ error: 'Invalid signature' });
        }
      }

      const payload = req.body;
      const webhookEvent = payload['webhookEvent'] as string;
      const issue = payload['issue'] as Record<string, unknown> | undefined;

      if (!issue) return reply.send({ ok: true });

      // Idempotency — prevent processing duplicate webhooks
      const issueId = issue['id'] as string;
      const timestamp = payload['timestamp'] as number;
      const idempotencyKey = `jira:webhook:${webhookEvent}:${issueId}:${timestamp}`;
      const isNew = await redis.set(idempotencyKey, '1', 'EX', 3600, 'NX');

      if (!isNew) {
        log.debug({ idempotencyKey }, 'Duplicate webhook, skipping');
        return reply.send({ ok: true });
      }

      log.info({ webhookEvent, issueKey: issue['key'] }, 'Jira webhook received');

      try {
        const changelog = (payload['changelog'] as { items?: JiraWebhookChangelog[] } | undefined)?.items ?? [];

        if (webhookEvent === 'jira:issue_created') {
          const fullIssue = await jira.getIssue(issue['key'] as string);
          await producer.send('jira.issue_created', {
            issue: fullIssue,
            createdBy: (payload['user'] as { accountId?: string })?.accountId ?? '',
          });
        } else if (webhookEvent === 'jira:issue_updated' && changelog.length > 0) {
          const fullIssue = await jira.getIssue(issue['key'] as string);
          await producer.send('jira.issue_updated', {
            issue: fullIssue,
            changeType: webhookEvent,
            changedFields: changelog,
            updatedBy: (payload['user'] as { accountId?: string })?.accountId ?? '',
          });
        }
      } catch (err) {
        log.error({ err, issueKey: issue['key'] }, 'Failed to process Jira webhook');
        // Still return 200 — Jira retries on non-200 which causes duplicates
      }

      return reply.send({ ok: true });
    },
  );

  // ─── Smart Notification Consumer ──────────────────────────────────────────
  const consumer = new TypedConsumer('jira-sync-notification-group');
  await consumer.connect();

  consumer.on('jira.issue_updated', async ({ payload }) => {
    const { issue, changedFields } = payload;

    // Only notify on significant changes — no spam
    const significantFields = ['assignee', 'status', 'priority'];
    const significant = changedFields.filter((f) =>
      significantFields.includes(f.field.toLowerCase()),
    );

    if (significant.length === 0) return;

    // Check for blocked status — always alert
    const becameBlocked = significant.some(
      (f) => f.field === 'status' && f.toString === 'Blocked',
    );

    // Dedup: don't send same notification twice in 5 minutes
    const dedupKey = `notify:${issue.key}:${significant.map((f) => f.field).join(',')}`;
    const alreadySent = await redis.set(dedupKey, '1', 'EX', 300, 'NX');
    if (!alreadySent) {
      log.debug({ issueKey: issue.key }, 'Notification deduped');
      return;
    }

    // Determine target channel (map project → Slack channel)
    const channel = getChannelForProject(issue.project.key);

    if (becameBlocked) {
      // Blocked issues → immediate DM to assignee + channel alert
      if (issue.assignee) {
        await slack.postMessage({
          channel: issue.assignee.accountId, // Slack DM by user ID (needs Slack-Jira mapping)
          text: `🚫 Your task is blocked: *${issue.key}*`,
          blocks: slack.buildBlockerAlertBlocks([issue]),
        });
      }
    }

    await slack.postMessage({
      channel,
      text: `Issue ${issue.key} updated`,
      blocks: slack.buildIssueUpdateBlocks(issue, significant),
    });

    log.info({ issueKey: issue.key, channel, fields: significant.map((f) => f.field) }, 'Notification sent');
  });

  await consumer.subscribe(['jira.issue_updated']);
  void consumer.run(); // non-blocking

  // ─── Health check ─────────────────────────────────────────────────────────
  fastify.get('/health', async () => ({ status: 'ok', service: 'jira-sync' }));
  fastify.get('/ready', async () => ({ status: 'ready' }));

  await fastify.listen({ port: config.PORT, host: '0.0.0.0' });
  log.info({ port: config.PORT }, 'jira-sync started');
}

function getChannelForProject(projectKey: string): string {
  // Map Jira project → Slack channel
  // In production, store this in PostgreSQL config table
  const mapping: Record<string, string> = {
    ENG: '#engineering',
    OPS: '#operations',
    DESIGN: '#design',
  };
  return mapping[projectKey] ?? '#engineering';
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Failed to start jira-sync');
  process.exit(1);
});
