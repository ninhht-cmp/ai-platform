import type { ReactionAddedHandler } from '@slack/bolt';
import { logger } from '@platform/config';
import type { TypedProducer } from '@platform/queue';

// =============================================================================
// Reaction Handler — emoji reactions trigger specific AI workflows
//
// Supported reactions:
//   🎫 (ticket)   → Create Jira issue from message
//   📝 (memo)     → Summarize thread and attach to Jira
//   ✅ (white_check_mark) → Mark related Jira issue as done
// =============================================================================

const log = logger.child({ handler: 'reaction' });

const SUPPORTED_REACTIONS = new Set(['ticket', 'memo', 'white_check_mark']);

export function handleReactionAdded(producer: TypedProducer): ReactionAddedHandler {
  return async ({ event }) => {
    if (!SUPPORTED_REACTIONS.has(event.reaction)) return;
    if (event.item.type !== 'message') return;

    log.info(
      { userId: event.user, reaction: event.reaction, channel: event.item.channel },
      'Supported reaction received',
    );

    await producer.send(
      'slack.reaction_added',
      {
        userId: event.user,
        reaction: event.reaction,
        channel: event.item.channel,
        messageTs: event.item.ts,
        itemUserId: event.item_user,
        teamId: event.team_id ?? '',
      },
      { key: `${event.item.channel}:${event.item.ts}` }, // Dedup by message
    );
  };
}
