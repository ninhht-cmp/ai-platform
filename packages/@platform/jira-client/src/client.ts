import { Version3Client } from 'jira.js';
import type { Redis } from 'ioredis';
import pRetry from 'p-retry';
import pThrottle from 'p-throttle';
import { logger } from '@platform/config';
import type {
  JiraIssue,
  JiraProject,
  JiraSprint,
  JiraSprintStats,
  CreateIssueInput,
  JiraPriority,
  JiraIssueStatus,
  JiraIssueType,
  JiraUser,
} from '@platform/types';

// =============================================================================
// Jira Client — Central wrapper for all Jira REST API calls
// Features: Redis caching, auto-retry on 429/5xx, throttling, type-safe
// =============================================================================

const CACHE_TTL = {
  issue: 300,      // 5 min — issues change frequently
  sprint: 600,     // 10 min — sprint data more stable
  project: 3600,   // 1 hour — projects rarely change
  user: 3600,
} as const;

export interface JiraClientOptions {
  baseUrl: string;
  email: string;
  apiToken: string;
  cache: Redis;
  defaultProject?: string;
}

export class JiraClient {
  private readonly client: Version3Client;
  private readonly cache: Redis;
  private readonly defaultProject: string;
  private readonly log = logger.child({ module: 'JiraClient' });

  // Throttle to 10 req/sec to stay within Jira API limits
  private readonly throttle = pThrottle({ limit: 10, interval: 1000 });

  constructor(opts: JiraClientOptions) {
    this.client = new Version3Client({
      host: opts.baseUrl,
      authentication: {
        basic: { email: opts.email, apiToken: opts.apiToken },
      },
    });
    this.cache = opts.cache;
    this.defaultProject = opts.defaultProject ?? 'ENG';
  }

  // ─── Issue Operations ──────────────────────────────────────────────────────

  async getIssue(key: string): Promise<JiraIssue> {
    const cacheKey = `jira:issue:${key}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) {
      this.log.debug({ key }, 'Cache hit for issue');
      return JSON.parse(cached) as JiraIssue;
    }

    const raw = await this.callWithRetry(() =>
      this.client.issues.getIssue({
        issueIdOrKey: key,
        fields: [
          'summary', 'description', 'status', 'priority', 'assignee',
          'reporter', 'project', 'issuetype', 'labels', 'components',
          'story_points', 'created', 'updated', 'resolutiondate', 'sprint',
        ],
      }),
    );

    const issue = this.transformIssue(raw);
    await this.cache.setex(cacheKey, CACHE_TTL.issue, JSON.stringify(issue));
    return issue;
  }

  async createIssue(input: CreateIssueInput): Promise<JiraIssue> {
    this.log.info({ summary: input.summary, project: input.projectKey }, 'Creating Jira issue');

    const created = await this.callWithRetry(() =>
      this.client.issues.createIssue({
        fields: {
          summary: input.summary,
          description: input.description
            ? {
                type: 'doc',
                version: 1,
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: input.description }],
                  },
                ],
              }
            : undefined,
          issuetype: { name: input.issueType },
          priority: { name: input.priority },
          project: { key: input.projectKey },
          assignee: input.assigneeAccountId
            ? { accountId: input.assigneeAccountId }
            : undefined,
          labels: input.labels ?? [],
          story_points: input.storyPoints,
        },
      }),
    );

    this.log.info({ issueKey: created.key }, 'Jira issue created');
    // Invalidate any cache for this project's issues
    await this.cache.del(`jira:issue:${created.key}`);

    return this.getIssue(created.key!);
  }

  async updateIssueStatus(key: string, transitionName: string): Promise<void> {
    const transitions = await this.callWithRetry(() =>
      this.client.issues.getTransitions({ issueIdOrKey: key }),
    );

    const transition = transitions.transitions?.find(
      (t) => t.name?.toLowerCase() === transitionName.toLowerCase(),
    );

    if (!transition?.id) {
      throw new Error(`Transition "${transitionName}" not found for issue ${key}`);
    }

    await this.callWithRetry(() =>
      this.client.issues.doTransition({
        issueIdOrKey: key,
        transition: { id: transition.id },
      }),
    );

    await this.cache.del(`jira:issue:${key}`);
    this.log.info({ key, transitionName }, 'Issue status updated');
  }

  async addComment(key: string, text: string): Promise<void> {
    await this.callWithRetry(() =>
      this.client.issueComments.addComment({
        issueIdOrKey: key,
        comment: {
          body: {
            type: 'doc',
            version: 1,
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text }],
              },
            ],
          },
        },
      }),
    );
  }

  // ─── Search ───────────────────────────────────────────────────────────────

  async searchJQL(
    jql: string,
    opts: { maxResults?: number } = {},
  ): Promise<JiraIssue[]> {
    this.log.debug({ jql }, 'Searching Jira JQL');

    const result = await this.callWithRetry(() =>
      this.client.issueSearch.searchForIssuesUsingJql({
        jql,
        maxResults: opts.maxResults ?? 50,
        fields: [
          'summary', 'status', 'priority', 'assignee', 'reporter',
          'project', 'issuetype', 'labels', 'created', 'updated',
        ],
      }),
    );

    return (result.issues ?? []).map((i) => this.transformIssue(i));
  }

  // ─── Sprint Operations ────────────────────────────────────────────────────

  async getActiveSprints(projectKey?: string): Promise<JiraSprint[]> {
    const project = projectKey ?? this.defaultProject;
    const cacheKey = `jira:sprints:active:${project}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) return JSON.parse(cached) as JiraSprint[];

    // Get board ID for the project first
    const boards = await this.callWithRetry(() =>
      this.client.boards.getAllBoards({ projectKeyOrId: project }),
    );

    const boardId = boards.values?.[0]?.id;
    if (!boardId) throw new Error(`No board found for project ${project}`);

    const sprintsResult = await this.callWithRetry(() =>
      this.client.board.getAllSprints({ boardId, state: 'active' }),
    );

    const sprints = (sprintsResult.values ?? []).map(this.transformSprint);
    await this.cache.setex(cacheKey, CACHE_TTL.sprint, JSON.stringify(sprints));
    return sprints;
  }

  async getSprintIssues(sprintId: number): Promise<JiraIssue[]> {
    const cacheKey = `jira:sprint:${sprintId}:issues`;
    const cached = await this.cache.get(cacheKey);
    if (cached) return JSON.parse(cached) as JiraIssue[];

    const result = await this.callWithRetry(() =>
      this.client.board.getIssuesForSprint({
        boardId: 0, // will be ignored, sprintId takes precedence
        sprintId,
        maxResults: 200,
      }),
    );

    const issues = (result.issues ?? []).map((i) => this.transformIssue(i));
    await this.cache.setex(cacheKey, CACHE_TTL.sprint, JSON.stringify(issues));
    return issues;
  }

  async getSprintStats(sprintId: number): Promise<JiraSprintStats> {
    const [sprint, issues] = await Promise.all([
      this.getActiveSprints().then((ss) => ss.find((s) => s.id === sprintId)),
      this.getSprintIssues(sprintId),
    ]);

    if (!sprint) throw new Error(`Sprint ${sprintId} not found`);

    const done = issues.filter((i) => i.status === 'Done').length;
    const blocked = issues.filter((i) => i.status === 'Blocked').length;
    const inProgress = issues.filter((i) => i.status === 'In Progress').length;
    const notStarted = issues.filter((i) => i.status === 'To Do').length;
    const spCompleted = issues
      .filter((i) => i.status === 'Done')
      .reduce((s, i) => s + (i.storyPoints ?? 0), 0);
    const spTotal = issues.reduce((s, i) => s + (i.storyPoints ?? 0), 0);

    return {
      sprint,
      total: issues.length,
      done,
      inProgress,
      blocked,
      notStarted,
      completionRate: issues.length ? Math.round((done / issues.length) * 100) : 0,
      storyPointsCompleted: spCompleted,
      storyPointsTotal: spTotal,
    };
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  private async callWithRetry<T>(fn: () => Promise<T>): Promise<T> {
    return pRetry(this.throttle(fn), {
      retries: 3,
      onFailedAttempt: (err) => {
        this.log.warn(
          { attempt: err.attemptNumber, remaining: err.retriesLeft, message: err.message },
          'Jira API call failed, retrying',
        );
      },
      shouldRetry: (err: unknown) => {
        // Retry on rate limit (429) or server errors (5xx)
        const status = (err as { status?: number }).status;
        return status === 429 || (status !== undefined && status >= 500);
      },
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private transformIssue(raw: any): JiraIssue {
    const f = raw.fields ?? {};
    return {
      id: raw.id as string,
      key: raw.key as string,
      summary: (f.summary as string) ?? '',
      description: f.description?.content?.[0]?.content?.[0]?.text as string | undefined,
      issueType: (f.issuetype?.name ?? 'Task') as JiraIssueType,
      status: (f.status?.name ?? 'To Do') as JiraIssueStatus,
      priority: (f.priority?.name ?? 'Medium') as JiraPriority,
      assignee: f.assignee ? this.transformUser(f.assignee) : undefined,
      reporter: this.transformUser(f.reporter),
      project: {
        id: f.project?.id as string,
        key: f.project?.key as string,
        name: f.project?.name as string,
      } satisfies JiraProject,
      sprint: f.sprint ? this.transformSprint(f.sprint) : undefined,
      labels: (f.labels as string[]) ?? [],
      components: ((f.components as { name: string }[]) ?? []).map((c) => c.name),
      storyPoints: (f.story_points as number | undefined) ?? (f.customfield_10016 as number | undefined),
      url: `${this.client.config.host}/browse/${raw.key}`,
      createdAt: new Date(f.created as string),
      updatedAt: new Date(f.updated as string),
      resolvedAt: f.resolutiondate ? new Date(f.resolutiondate as string) : undefined,
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private transformUser(raw: any): JiraUser {
    return {
      accountId: raw.accountId as string,
      displayName: raw.displayName as string,
      emailAddress: raw.emailAddress as string | undefined,
      avatarUrl: raw.avatarUrls?.['48x48'] as string | undefined,
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private transformSprint(raw: any): JiraSprint {
    return {
      id: raw.id as number,
      name: raw.name as string,
      state: raw.state as 'active' | 'closed' | 'future',
      startDate: raw.startDate ? new Date(raw.startDate as string) : undefined,
      endDate: raw.endDate ? new Date(raw.endDate as string) : undefined,
      goal: raw.goal as string | undefined,
    };
  }
}
