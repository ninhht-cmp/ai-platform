import type { SlashCommand } from '@slack/bolt';
import { logger } from '@platform/config';
import type { TypedProducer } from '@platform/queue';

// =============================================================================
// Slash Command Handler — /jira <query>
// Usage:
//   /jira task nào của tôi đang in progress?
//   /jira sprint summary
//   /jira workload team
// =============================================================================

const log = logger.child({ handler: 'slash-command' });

export function handleSlashCommand(producer: TypedProducer) {
  return async ({ command, ack, respond }: { command: SlashCommand; ack: () => Promise<void>; respond: (msg: { text: string }) => Promise<void> }) => {
    // Acknowledge within 3 seconds — required by Slack
    await ack();

    const text = command.text.trim();
    log.info({ userId: command.user_id, command: command.command, text }, 'Slash command received');

    if (!text) {
      await respond({
        text: [
          '📋 *Cách dùng /jira:*',
          '• `/jira task nào của tôi đang blocked?` — tìm task theo câu hỏi',
          '• `/jira sprint summary` — tóm tắt sprint hiện tại',
          '• `/jira workload` — phân tích workload team',
        ].join('\n'),
      });
      return;
    }

    try {
      await producer.send(
        'ai.jql_query_request',
        {
          userId: command.user_id,
          userQuery: text,
          channel: command.channel_id,
          teamId: command.team_id,
        },
        { key: command.user_id },
      );

      await respond({ text: '🔍 Đang tìm kiếm...' });
    } catch (err) {
      log.error({ err, userId: command.user_id }, 'Failed to publish slash command');
      await respond({ text: '❌ Có lỗi xảy ra, vui lòng thử lại.' });
    }
  };
}
