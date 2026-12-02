import { CreateSession } from './types';

/** Keep the ids and environment variables in sync with src-tauri/src/ai.rs. */
export type ProviderId = 'gemini' | 'claude' | 'openai';

export interface ProviderInfo {
  id: ProviderId;
  /** Shown in Settings. */
  label: string;
  /** Shown in messages. */
  name: string;
  envVar: string;
  defaultModel: string;
  /** Offered in Settings; any model ID can be typed. */
  suggestedModels: string[];
  /** Loaded on first use, so only the chosen provider's SDK is downloaded into the page. */
  load(): Promise<{ createSession: CreateSession }>;
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    name: 'Gemini',
    envVar: 'GEMINI_API_KEY',
    // An alias for the newest Flash model.
    defaultModel: 'gemini-flash-latest',
    suggestedModels: ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-pro-preview'],
    load: () => import('./gemini'),
  },
  claude: {
    id: 'claude',
    label: 'Anthropic Claude',
    name: 'Claude',
    envVar: 'ANTHROPIC_API_KEY',
    defaultModel: 'claude-opus-5-5',
    suggestedModels: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
    load: () => import('./claude'),
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    name: 'OpenAI',
    envVar: 'OPENAI_API_KEY',
    defaultModel: 'gpt-6.1-sol',
    suggestedModels: ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
    load: () => import('./openai'),
  },
};

export const DEFAULT_PROVIDER: ProviderId = 'gemini';

export type KeySource = 'keychain' | 'environment' | 'none';

/** Returned by the `get_ai_config` command (src-tauri/src/ai.rs). */
export interface AiConfig {
  provider: string | null;
  models: Record<string, string>;
  keySources: Record<ProviderId, KeySource>;
  /** Changes whenever settings or keys change. */
  revision: number;
}

export function isProviderId(id: unknown): id is ProviderId {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(PROVIDERS, id);
}

/** The provider and model to use, filling in defaults for anything not saved. */
export function activeSelection(config: AiConfig): { provider: ProviderInfo; model: string } {
  const provider = PROVIDERS[isProviderId(config.provider) ? config.provider : DEFAULT_PROVIDER];
  return { provider, model: config.models[provider.id] || provider.defaultModel };
}
