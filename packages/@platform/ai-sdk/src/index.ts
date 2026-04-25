import { config } from '@platform/config';
import { AiSdk } from './sdk.js';

export { AiSdk } from './sdk.js';
export type { CompletionOptions, StructuredOutput } from './sdk.js';

let _instance: AiSdk | null = null;

export function createAiSdk(): AiSdk {
  if (!_instance) {
    _instance = new AiSdk(config.ANTHROPIC_API_KEY);
  }
  return _instance;
}
