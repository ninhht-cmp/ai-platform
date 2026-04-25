// =============================================================================
// Platform Event Types — Kafka message contracts
// Mỗi event PHẢI có eventId, timestamp, sourceService
// =============================================================================

import type { JiraIssue, JiraWebhookChangelog, JiraSprint } from './jira.js';

// ─── Base ────────────────────────────────────────────────────────────────────
export interface BaseEvent {
  eventId: string;        // UUID v4
  timestamp: string;      // ISO 8601
  sourceService: string;  // e.g. "event-gateway", "jira-sync"
}

// ─── Slack Events ─────────────────────────────────────────────────────────────
export interface SlackMentionPayload {
  userId: string;
  userName: string;
  text: string;           // Full text including @mention
  cleanText: string;      // Text without @mention prefix
  channel: string;
  channelName?: string;
  ts: string;
  threadTs?: string;      // Present if reply in thread
  teamId: string;
}

export interface SlackReactionPayload {
  userId: string;
  reaction: string;       // e.g. "ticket", "memo", "white_check_mark"
  channel: string;
  messageTs: string;
  itemUserId: string;     // Author of the reacted message
  teamId: string;
}

export interface SlackSlashCommandPayload {
  userId: string;
  userName: string;
  command: string;        // e.g. "/jira"
  text: string;
  channel: string;
  channelName: string;
  teamId: string;
  responseUrl: string;
}

// ─── Jira Events ──────────────────────────────────────────────────────────────
export interface JiraIssueUpdatedPayload {
  issue: JiraIssue;
  changeType: string;     // e.g. "jira:issue_updated"
  changedFields: JiraWebhookChangelog[];
  updatedBy: string;      // accountId
}

export interface JiraIssueCreatedPayload {
  issue: JiraIssue;
  createdBy: string;
}

export interface JiraSprintStartedPayload {
  sprint: JiraSprint;
  issues: JiraIssue[];
  projectKey: string;
}

// ─── AI Request Events ────────────────────────────────────────────────────────
export interface AISummarizeRequestPayload {
  type: 'sprint_summary' | 'thread_summary' | 'standup';
  data: Record<string, unknown>;
  replyChannel: string;
  threadTs?: string;
  requestedBy?: string;
}

export interface AIJqlQueryRequestPayload {
  userId: string;
  userQuery: string;      // Natural language query
  channel: string;
  threadTs?: string;
  teamId: string;
}

export interface AIResponsePayload {
  targetChannel: string;
  threadTs?: string;
  text: string;
  blocks?: unknown[];     // Slack Block Kit blocks
  requestEventId: string; // Link back to original request
}

// ─── Typed Event Map ──────────────────────────────────────────────────────────
export type PlatformEventMap = {
  'slack.mention': SlackMentionPayload;
  'slack.reaction_added': SlackReactionPayload;
  'slack.slash_command': SlackSlashCommandPayload;
  'jira.issue_updated': JiraIssueUpdatedPayload;
  'jira.issue_created': JiraIssueCreatedPayload;
  'jira.sprint_started': JiraSprintStartedPayload;
  'ai.summarize_request': AISummarizeRequestPayload;
  'ai.jql_query_request': AIJqlQueryRequestPayload;
  'ai.response': AIResponsePayload;
};

export type PlatformEventTopic = keyof PlatformEventMap;

export type PlatformEvent<T extends PlatformEventTopic = PlatformEventTopic> =
  BaseEvent & {
    type: T;
    payload: PlatformEventMap[T];
  };
