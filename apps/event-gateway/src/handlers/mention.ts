import type { AppMentionHandler } from '@slack/bolt';
import { logger } from '@platform/config';
import type { TypedProducer } from '@platform/queue';

// =============================================================================
// Mention Handler — triggered when someone @mentions the bot
// Publishes to slack.mention Kafka topic for ai-engine to process
// =============================================================================

const log = logger.child({ handler: 'mention' });

export function handleMention(producer: TypedProducer): AppMentionHandler {
  return async ({ event, say, client }) => {
    log.info({ userId: event.user, channel: event.channel, ts: event.ts }, 'Mention received');

    // Acknowledge immediately to avoid Slack's 3s timeout
    // ai-engine will process async and reply in thread
    const thinkingMsg = await say({
      text: '🤔 Đang xử lý...',
      thread_ts: event.ts,
    });

    // Strip the @mention prefix to get clean query text
    const cleanText = event.text.replace(/<@[A-Z0-9]+>/g, '').trim();

    if (!cleanText) {
      await client.chat.update({
        channel: event.channel,
        ts: thinkingMsg.ts!,
        text: '👋 Bạn cần gì? Ví dụ: `@bot task nào đang bị block?` hoặc `@bot tóm tắt sprint`',
      });
      return;
    }

    try {
      // Detect user intent to route to correct AI handler
      const intent = detectIntent(cleanText);

      await producer.send(
        intent === 'jql_query' ? 'ai.jql_query_request' : 'slack.mention',
        intent === 'jql_query'
          ? {
              userId: event.user,
              userQuery: cleanText,
              channel: event.channel,
              threadTs: event.ts,
              teamId: event.team ?? '',
            }
          : {
              userId: event.user,
              userName: event.user,
              text: event.text,
              cleanText,
              channel: event.channel,
              ts: event.ts,
              threadTs: event.thread_ts,
              teamId: event.team ?? '',
            },
        { key: event.user },
      );

      log.debug({ intent, userId: event.user }, 'Mention published to Kafka');
    } catch (err) {
      log.error({ err, userId: event.user }, 'Failed to publish mention event');
      await client.chat.update({
        channel: event.channel,
        ts: thinkingMsg.ts!,
        text: '❌ Có lỗi xảy ra, vui lòng thử lại sau.',
      });
    }
  };
}

// Simple intent detection — ai-engine handles the heavy NLP
function detectIntent(text: string): 'jql_query' | 'general' {
  const jqlKeywords = [
    'task', 'ticket', 'issue', 'bug', 'story',
    'sprint', 'block', 'done', 'pending', 'assign',
    'ai nào', 'ai đang', 'list', 'show', 'find', 'get',
  ];
  const lower = text.toLowerCase();
  return jqlKeywords.some((kw) => lower.includes(kw)) ? 'jql_query' : 'general';
}
