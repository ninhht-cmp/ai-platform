import Anthropic from '@anthropic-ai/sdk';
import pRetry from 'p-retry';
import { logger, config } from '@platform/config';

// =============================================================================
// AI SDK — Claude abstraction
// Centralises all LLM calls: retry, logging, token tracking, model switching
// =============================================================================

const MODEL = 'claude-sonnet-4-20250514';
const MAX_TOKENS = 4096;

export interface CompletionOptions {
  system?: string;
  maxTokens?: number;
  temperature?: number;
}

export interface StructuredOutput<T> {
  data: T;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
}

export class AiSdk {
  private readonly client: Anthropic;
  private readonly log = logger.child({ module: 'AiSdk' });

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  // ─── Raw completion ───────────────────────────────────────────────────────

  async complete(prompt: string, opts: CompletionOptions = {}): Promise<string> {
    const start = Date.now();

    const response = await pRetry(
      () =>
        this.client.messages.create({
          model: MODEL,
          max_tokens: opts.maxTokens ?? MAX_TOKENS,
          system: opts.system,
          messages: [{ role: 'user', content: prompt }],
        }),
      {
        retries: 3,
        onFailedAttempt: (err) => {
          this.log.warn({ attempt: err.attemptNumber, message: err.message }, 'Claude API retry');
        },
      },
    );

    const text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');

    this.log.info(
      {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        durationMs: Date.now() - start,
      },
      'Claude completion done',
    );

    return text;
  }

  // ─── Structured JSON output ───────────────────────────────────────────────

  async completeStructured<T>(
    prompt: string,
    opts: CompletionOptions & { schema: string },
  ): Promise<StructuredOutput<T>> {
    const start = Date.now();
    const systemPrompt = [
      opts.system,
      `You MUST respond with a valid JSON object matching this schema:\n${opts.schema}`,
      'Do not include any explanation, markdown fences, or extra text — only the raw JSON object.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const response = await pRetry(
      () =>
        this.client.messages.create({
          model: MODEL,
          max_tokens: opts.maxTokens ?? MAX_TOKENS,
          system: systemPrompt,
          messages: [{ role: 'user', content: prompt }],
        }),
      { retries: 3 },
    );

    const raw = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');

    // Strip any accidental markdown fences
    const cleaned = raw.replace(/^```(?:json)?\n?/m, '').replace(/\n?```$/m, '').trim();

    let data: T;
    try {
      data = JSON.parse(cleaned) as T;
    } catch {
      this.log.error({ raw, cleaned }, 'Failed to parse Claude JSON response');
      throw new Error(`Claude returned invalid JSON: ${cleaned.slice(0, 200)}`);
    }

    return {
      data,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      durationMs: Date.now() - start,
    };
  }

  // ─── Common prompts ───────────────────────────────────────────────────────

  async extractIssueFromText(text: string): Promise<{
    title: string;
    description: string;
    priority: 'Critical' | 'High' | 'Medium' | 'Low';
    issueType: 'Bug' | 'Task' | 'Story';
    labels: string[];
  }> {
    return (
      await this.completeStructured(
        `Extract a Jira issue from this Slack conversation:\n\n${text}`,
        {
          system:
            'You are a project management assistant. Extract actionable issue details from Slack messages. Be concise and professional.',
          schema: JSON.stringify({
            title: 'string — short, actionable summary under 80 chars',
            description: 'string — detailed description in markdown',
            priority: 'Critical | High | Medium | Low',
            issueType: 'Bug | Task | Story',
            labels: 'string[] — relevant labels e.g. ["frontend","auth","api"]',
          }),
        },
      )
    ).data;
  }

  async summarizeSprint(
    sprintName: string,
    issues: Array<{ key: string; summary: string; status: string; assignee?: string }>,
    blockers: Array<{ key: string; summary: string }>,
  ): Promise<string> {
    const issueList = issues
      .map((i) => `- [${i.status}] ${i.key}: ${i.summary} (${i.assignee ?? 'unassigned'})`)
      .join('\n');

    const blockerList = blockers.map((b) => `- ${b.key}: ${b.summary}`).join('\n');

    const prompt = `
Sprint: ${sprintName}

Issues (${issues.length} total):
${issueList}

Blockers (${blockers.length}):
${blockerList || 'None'}

Write a concise sprint summary in Vietnamese for the engineering team. 
Include: overall progress, key achievements, risks, and suggestions for the team.
Keep it under 300 words. Format using bullet points where appropriate.
`;

    return this.complete(prompt, {
      system:
        'You are an experienced engineering manager. Write clear, constructive sprint summaries in Vietnamese.',
      maxTokens: 1024,
    });
  }

  async convertNlToJql(
    userQuery: string,
    context: { currentUser?: string; projectKey?: string },
  ): Promise<string> {
    const prompt = `
Convert this Vietnamese/English query to a valid Jira JQL statement.

Query: "${userQuery}"

Context:
- Current user account ID: ${context.currentUser ?? 'unknown'}
- Default project: ${context.projectKey ?? 'ENG'}
- Today: ${new Date().toISOString().split('T')[0]}

JQL field references:
- assignee = currentUser() or assignee = "accountId"
- status in ("To Do", "In Progress", "Blocked", "Done")
- priority in (Critical, High, Medium, Low)
- sprint in openSprints()
- sprint in closedSprints()
- created >= -7d (last 7 days)
- labels = "label-name"
- project = "PROJECT_KEY"

Return ONLY the JQL string, nothing else.
`;

    const jql = await this.complete(prompt, {
      system: 'You are a Jira JQL expert. Output only valid JQL, no explanation.',
      maxTokens: 256,
    });

    return jql.trim();
  }

  async summarizeThread(messages: string[]): Promise<string> {
    const thread = messages.join('\n');
    return this.complete(
      `Summarize this Slack thread into key decisions and action items:\n\n${thread}`,
      {
        system:
          'You are a technical writer. Create concise summaries with clear action items. Write in Vietnamese.',
        maxTokens: 512,
      },
    );
  }
}
