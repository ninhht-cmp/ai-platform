// =============================================================================
// Jira Domain Types
// =============================================================================

export type JiraIssueStatus =
  | 'To Do'
  | 'In Progress'
  | 'In Review'
  | 'Blocked'
  | 'Done'
  | 'Cancelled';

export type JiraPriority = 'Critical' | 'High' | 'Medium' | 'Low';

export type JiraIssueType =
  | 'Story'
  | 'Bug'
  | 'Task'
  | 'Epic'
  | 'Sub-task'
  | 'Spike';

export interface JiraUser {
  accountId: string;
  displayName: string;
  emailAddress?: string;
  avatarUrl?: string;
}

export interface JiraIssue {
  id: string;
  key: string; // e.g. "ENG-123"
  summary: string;
  description?: string;
  issueType: JiraIssueType;
  status: JiraIssueStatus;
  priority: JiraPriority;
  assignee?: JiraUser;
  reporter: JiraUser;
  project: JiraProject;
  sprint?: JiraSprint;
  labels: string[];
  components: string[];
  storyPoints?: number;
  url: string;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt?: Date;
}

export interface JiraProject {
  id: string;
  key: string; // e.g. "ENG"
  name: string;
  avatarUrl?: string;
}

export interface JiraSprint {
  id: number;
  name: string;
  state: 'active' | 'closed' | 'future';
  startDate?: Date;
  endDate?: Date;
  goal?: string;
}

export interface JiraSprintStats {
  sprint: JiraSprint;
  total: number;
  done: number;
  inProgress: number;
  blocked: number;
  notStarted: number;
  completionRate: number; // 0-100
  storyPointsCompleted: number;
  storyPointsTotal: number;
}

export interface CreateIssueInput {
  summary: string;
  description?: string;
  issueType: JiraIssueType;
  priority: JiraPriority;
  projectKey: string;
  assigneeAccountId?: string;
  labels?: string[];
  storyPoints?: number;
}

export interface JiraWebhookChangelog {
  field: string;
  fieldType: string;
  from?: string;
  fromString?: string;
  to?: string;
  toString?: string;
}
