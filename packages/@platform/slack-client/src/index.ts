import { config } from '@platform/config';
import { SlackClient } from './client.js';

export { SlackClient } from './client.js';
export type { SlackMessage } from './client.js';

let _instance: SlackClient | null = null;

export function createSlackClient(): SlackClient {
  if (!_instance) {
    _instance = new SlackClient(config.SLACK_BOT_TOKEN);
  }
  return _instance;
}
