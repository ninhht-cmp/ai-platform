import { WebClient } from "@slack/web-api";
import type { Block, KnownBlock } from "@slack/types";
import pThrottle from "p-throttle";
import { logger } from "@platform/config";
import type {
  JiraIssue,
  JiraSprintStats,
  JiraWebhookChangelog,
} from "@platform/types";

// =============================================================================
// Slack Client — WebAPI wrapper with Block Kit builders and rate limiting
// Slack Tier 3 limit: 50 req/min → throttle to 40/min to be safe
// =============================================================================

// @slack/web-api@7.x moved blocks type to @slack/types
type SlackBlocks = (KnownBlock | Block)[];

export interface SlackMessage {
  channel: string;
  text: string;
  threadTs?: string;
  blocks?: SlackBlocks;
}

export class SlackClient {
  private readonly client: WebClient;
  private readonly log = logger.child({ module: "SlackClient" });

  // Tier-3 methods (postMessage, reactions) — 50 req/min Slack limit
  private readonly throttledPost = pThrottle({ limit: 40, interval: 60_000 });

  constructor(token: string) {
    this.client = new WebClient(token);
  }

  // ─── Messaging ────────────────────────────────────────────────────────────

  async postMessage(msg: SlackMessage): Promise<string | undefined> {
    const send = this.throttledPost(async () => {
      const res = await this.client.chat.postMessage({
        channel: msg.channel,
        text: msg.text,
        // exactOptionalPropertyTypes: omit key entirely when undefined
        ...(msg.threadTs !== undefined && { thread_ts: msg.threadTs }),
        ...(msg.blocks !== undefined && { blocks: msg.blocks }),
        unfurl_links: false,
        unfurl_media: false,
      });
      this.log.debug({ channel: msg.channel, ts: res.ts }, "Message posted");
      return res.ts;
    });
    return send();
  }

  async updateMessage(
    channel: string,
    ts: string,
    text: string,
    blocks?: SlackBlocks,
  ): Promise<void> {
    await this.client.chat.update({
      channel,
      ts,
      text,
      ...(blocks !== undefined && { blocks }),
    });
  }

  async replyInThread(
    channel: string,
    threadTs: string,
    text: string,
    blocks?: SlackBlocks,
  ): Promise<string | undefined> {
    return this.postMessage({
      channel,
      text,
      threadTs,
      ...(blocks !== undefined && { blocks }),
    });
  }

  // ─── Thread reading ───────────────────────────────────────────────────────

  async getThreadMessages(
    channel: string,
    threadTs: string,
  ): Promise<string[]> {
    const res = await this.client.conversations.replies({
      channel,
      ts: threadTs,
      limit: 100,
    });
    return (res.messages ?? [])
      .filter((m) => {
        const msg = m as { type?: string; subtype?: string };
        return msg.type === "message" && !msg.subtype;
      })
      .map((m) => {
        const msg = m as { username?: string; user?: string; text?: string };
        return `[${msg.username ?? msg.user ?? "unknown"}]: ${msg.text ?? ""}`;
      })
      .filter((t) => t.trim().length > 0);
  }

  async getMessage(channel: string, ts: string): Promise<string | null> {
    const res = await this.client.conversations.history({
      channel,
      latest: ts,
      limit: 1,
      inclusive: true,
    });
    return res.messages?.[0]?.text ?? null;
  }

  // ─── User Lookup ──────────────────────────────────────────────────────────

  async getUserInfo(
    userId: string,
  ): Promise<{ displayName: string; email?: string }> {
    const res = await this.client.users.info({ user: userId });
    const displayName =
      res.user?.profile?.display_name ?? res.user?.name ?? userId;
    const email = res.user?.profile?.email;
    return email !== undefined ? { displayName, email } : { displayName };
  }

  // ─── Block Kit Builders ───────────────────────────────────────────────────

  buildIssueCreatedBlocks(issue: JiraIssue, requestedBy?: string): SlackBlocks {
    const priorityEmoji: Record<string, string> = {
      Critical: "🔴",
      High: "🟠",
      Medium: "🟡",
      Low: "🟢",
    };
    const emoji = priorityEmoji[issue.priority] ?? "⚪";

    return [
      {
        type: "header",
        text: { type: "plain_text", text: `✅ Ticket created: ${issue.key}` },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: `*<${issue.url}|${issue.summary}>*` },
        fields: [
          { type: "mrkdwn", text: `*Priority*\n${emoji} ${issue.priority}` },
          { type: "mrkdwn", text: `*Type*\n${issue.issueType}` },
          {
            type: "mrkdwn",
            text: `*Assignee*\n${issue.assignee?.displayName ?? "Unassigned"}`,
          },
          { type: "mrkdwn", text: `*Project*\n${issue.project.key}` },
        ],
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: requestedBy
              ? `Created by <@${requestedBy}> via AI 🤖`
              : "Created via AI 🤖",
          },
        ],
      },
    ];
  }

  buildIssueUpdateBlocks(
    issue: JiraIssue,
    changes: JiraWebhookChangelog[],
  ): SlackBlocks {
    const changedText = changes
      .map(
        (c) =>
          `• *${c.field}*: ${c.fromString ?? "none"} → *${c.toString ?? "none"}*`,
      )
      .join("\n");

    return [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `📋 *<${issue.url}|${issue.key}: ${issue.summary}>* was updated\n\n${changedText}`,
        },
        accessory: {
          type: "button",
          text: { type: "plain_text", text: "View in Jira" },
          url: issue.url,
          action_id: "view_jira_issue",
        },
      },
    ];
  }

  buildSprintSummaryBlocks(
    stats: JiraSprintStats,
    summary: string,
  ): SlackBlocks {
    const progressBar = this.buildProgressBar(stats.completionRate);

    return [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `📊 Sprint Summary: ${stats.sprint.name}`,
        },
      },
      {
        type: "section",
        fields: [
          {
            type: "mrkdwn",
            text: `*Completion*\n${progressBar} ${stats.completionRate}%`,
          },
          {
            type: "mrkdwn",
            text: `*Story Points*\n${stats.storyPointsCompleted} / ${stats.storyPointsTotal}`,
          },
          { type: "mrkdwn", text: `*Done*\n✅ ${stats.done}` },
          { type: "mrkdwn", text: `*In Progress*\n🔄 ${stats.inProgress}` },
          { type: "mrkdwn", text: `*Blocked*\n🚫 ${stats.blocked}` },
          { type: "mrkdwn", text: `*Not Started*\n📋 ${stats.notStarted}` },
        ],
      },
      { type: "divider" },
      {
        type: "section",
        text: { type: "mrkdwn", text: `*AI Summary*\n${summary}` },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `Generated by AI 🤖 • ${new Date().toLocaleDateString("vi-VN")}`,
          },
        ],
      },
    ];
  }

  buildBlockerAlertBlocks(issues: JiraIssue[]): SlackBlocks {
    const issueList = issues
      .map(
        (i) =>
          `• <${i.url}|${i.key}>: ${i.summary} — ${i.assignee?.displayName ?? "Unassigned"}`,
      )
      .join("\n");

    return [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `🚫 ${issues.length} Blocked Issue${issues.length > 1 ? "s" : ""} Detected`,
        },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: issueList },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: "These issues may be blocking your sprint. Please review and unblock.",
          },
        ],
      },
    ];
  }

  buildAIResponseBlocks(text: string): SlackBlocks {
    return [
      {
        type: "section",
        text: { type: "mrkdwn", text },
      },
      {
        type: "context",
        elements: [{ type: "mrkdwn", text: "Powered by AI 🤖" }],
      },
    ];
  }

  private buildProgressBar(percent: number): string {
    const filled = Math.round(percent / 10);
    const empty = 10 - filled;
    return "█".repeat(filled) + "░".repeat(empty);
  }
}
