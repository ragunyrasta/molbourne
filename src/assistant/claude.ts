import Anthropic from '@anthropic-ai/sdk';
import { SETTINGS_HINT } from '../platform';
import { SYSTEM_PROMPT, TOOLS } from './tools';
import { CreateSession, ModelTurn } from './types';

/**
 * Models that accept server-side refusal fallbacks: if a safety classifier declines a request
 * (e.g. a false positive on biology content), the API re-runs it on a fallback model.
 */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

/** Anthropic Claude via the Messages API with a manual tool loop; the history is kept append-only. */
export const createSession: CreateSession = (apiKey, model) => {
  // The key is the user's own and stays on this machine; the app calls the API directly.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const tools: Anthropic.Beta.BetaTool[] = TOOLS.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  const fallback = FALLBACK_MODELS.has(model)
    ? { betas: ['server-side-fallback-2026-07-01'] as Anthropic.Beta.AnthropicBeta[], fallbacks: 'default' as const }
    : {};

  async function next(): Promise<ModelTurn> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await client.beta.messages.create({
        model,
        max_tokens: 16000,
        system: SYSTEM_PROMPT,
        tools,
        messages,
        cache_control: { type: 'ephemeral' },
        ...fallback,
      });
    } catch (e) {
      throw describeError(e, model);
    }
    // Append the full content (thinking blocks included) so later turns stay valid.
    messages.push({ role: 'assistant', content: response.content });
    if (response.stop_reason === 'refusal') {
      const category = response.stop_details?.category;
      throw new Error(`Claude declined this request${category ? ` (${category})` : ''}.`);
    }
    const calls = response.content
      .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
      .map(b => ({ id: b.id, name: b.name, args: (b.input ?? {}) as Record<string, unknown> }));
    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map(b => b.text)
      .join('\n');
    return { calls, text };
  }

  return {
    send(text) {
      messages.push({ role: 'user', content: text });
      return next();
    },
    sendToolResults(results) {
      // All results for one turn go back in a single user message.
      messages.push({
        role: 'user',
        content: results.map(({ call, output }) => ({
          type: 'tool_result' as const,
          tool_use_id: call.id ?? '',
          content: JSON.stringify(output),
          ...('error' in output ? { is_error: true } : {}),
        })),
      });
      return next();
    },
  };
};

function describeError(e: unknown, model: string): Error {
  if (e instanceof Anthropic.AuthenticationError) return new Error(`Claude rejected the API key. Update it in ${SETTINGS_HINT}.`);
  if (e instanceof Anthropic.PermissionDeniedError) return new Error(`This API key can't use ${model}. Check your Anthropic account or choose another model.`);
  if (e instanceof Anthropic.NotFoundError) return new Error(`Claude has no model '${model}'. Choose another in ${SETTINGS_HINT}.`);
  if (e instanceof Anthropic.RateLimitError) return new Error('Claude rate limit reached. Try again shortly.');
  if (e instanceof Anthropic.APIError) return new Error(`Claude API error ${e.status ?? ''}: ${e.message}`);
  return e instanceof Error ? e : new Error(String(e));
}
