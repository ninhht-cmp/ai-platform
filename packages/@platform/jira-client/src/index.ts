import { Redis } from 'ioredis';
import { config } from '@platform/config';
import { JiraClient } from './client.js';

export { JiraClient } from './client.js';
export type { JiraClientOptions } from './client.js';

// Singleton factory — gọi createJiraClient() thay vì new JiraClient() trực tiếp
let _instance: JiraClient | null = null;

export function createJiraClient(cache: Redis): JiraClient {
  if (!_instance) {
    _instance = new JiraClient({
      baseUrl: config.JIRA_BASE_URL,
      email: config.JIRA_USER_EMAIL,
      apiToken: config.JIRA_API_TOKEN,
      cache,
      defaultProject: config.JIRA_DEFAULT_PROJECT,
    });
  }
  return _instance;
}
