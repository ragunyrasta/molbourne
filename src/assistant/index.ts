import { invoke, isTauri } from '@tauri-apps/api/core';
import { SETTINGS_HINT } from '../platform';
import { SceneActions } from '../scene';
import { activeSelection, AiConfig, ProviderInfo } from './providers';
import { runTool } from './tools';
import { ProviderSession, ToolResult } from './types';

/** Upper bound on request -> tool calls -> results round trips for one prompt. */
const MAX_TOOL_ROUNDS = 8;

/**
 * Translates natural-language requests into SceneActions calls with the provider and model
 * chosen in Settings. The conversation continues across requests until settings change.
 */
export class Assistant {
  private session?: { signature: string; chat: ProviderSession };

  constructor(private scene: SceneActions) {}

  /** Runs one request to completion and returns the model's closing reply. */
  async ask(prompt: string, onStart?: (provider: ProviderInfo) => void): Promise<string> {
    if (!isTauri()) throw new Error('The assistant needs the desktop app, which provides the API keys.');
    const config = await invoke<AiConfig>('get_ai_config');
    const { provider, model } = activeSelection(config);
    onStart?.(provider);

    const signature = `${provider.id}|${model}|${config.revision}`;
    if (this.session?.signature !== signature) {
      this.session = { signature, chat: await startSession(provider, model) };
    }
    const chat = this.session.chat;
    try {
      let turn = await chat.send(`Scene:\n${this.scene.describe()}\n\nRequest: ${prompt}`);
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (turn.calls.length === 0) return turn.text.trim() || 'Done.';
        // Run in order: a reply like [hide all, show ..., color ...] depends on it.
        const results: ToolResult[] = [];
        for (const call of turn.calls) results.push({ call, output: await runTool(this.scene, call) });
        turn = await chat.sendToolResults(results);
      }
      throw new Error(`Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls.`);
    } catch (e) {
      // The history may now end on an unanswered tool call, which the APIs reject; start over next time.
      this.session = undefined;
      throw e;
    }
  }
}

async function startSession(provider: ProviderInfo, model: string): Promise<ProviderSession> {
  const apiKey = await invoke<string | null>('get_api_key', { provider: provider.id });
  if (!apiKey) {
    throw new Error(`No API key for ${provider.name}. Add one in ${SETTINGS_HINT}, or set ${provider.envVar} before starting the app.`);
  }
  const { createSession } = await provider.load();
  return createSession(apiKey, model);
}
