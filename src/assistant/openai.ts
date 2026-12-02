import OpenAI from 'openai';
import { SETTINGS_HINT } from '../platform';
import { SYSTEM_PROMPT, TOOLS } from './tools';
import { CreateSession, ModelTurn, ToolCall } from './types';

/**
 * OpenAI via the Responses API (which current GPT models require for tool calling).
 * Each turn continues from the previous response ID, so OpenAI keeps the history.
 */
export const createSession: CreateSession = (apiKey, model) => {
  // The key is the user's own and stays on this machine; the app calls the API directly.
  const client = new OpenAI({ apiKey, dangerouslyAllowBrowser: true });
  const tools: OpenAI.Responses.FunctionTool[] = TOOLS.map(t => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    strict: false,
  }));
  let previousResponseId: string | undefined;

  async function next(input: OpenAI.Responses.ResponseInput): Promise<ModelTurn> {
    let response: OpenAI.Responses.Response;
    try {
      response = await client.responses.create({
        model,
        instructions: SYSTEM_PROMPT,
        tools,
        input,
        previous_response_id: previousResponseId,
      });
    } catch (e) {
      throw describeError(e, model);
    }
    previousResponseId = response.id;

    const calls: ToolCall[] = [];
    for (const item of response.output) {
      if (item.type === 'function_call') calls.push(parseCall(item));
      if (item.type === 'message') {
        const refusal = item.content.find(part => part.type === 'refusal');
        if (refusal) throw new Error(`OpenAI declined this request: ${refusal.refusal}`);
      }
    }
    if (calls.length === 0 && !response.output_text && response.status === 'incomplete') {
      throw new Error(`OpenAI stopped early (${response.incomplete_details?.reason ?? 'incomplete'}).`);
    }
    return { calls, text: response.output_text };
  }

  return {
    send: text => next([{ role: 'user', content: text }]),
    sendToolResults: results => next(results.map(({ call, output }) => ({
      type: 'function_call_output' as const,
      call_id: call.id ?? '',
      output: JSON.stringify(output),
    }))),
  };
};

function parseCall(item: OpenAI.Responses.ResponseFunctionToolCall): ToolCall {
  try {
    return { id: item.call_id, name: item.name, args: JSON.parse(item.arguments || '{}') };
  } catch {
    return { id: item.call_id, name: item.name, args: {}, argsError: 'The arguments were not valid JSON.' };
  }
}

function describeError(e: unknown, model: string): Error {
  if (e instanceof OpenAI.AuthenticationError) return new Error(`OpenAI rejected the API key. Update it in ${SETTINGS_HINT}.`);
  if (e instanceof OpenAI.PermissionDeniedError) return new Error(`This API key can't use ${model}. Check your OpenAI account or choose another model.`);
  if (e instanceof OpenAI.NotFoundError) return new Error(`OpenAI has no model '${model}'. Choose another in ${SETTINGS_HINT}.`);
  if (e instanceof OpenAI.RateLimitError) return new Error('OpenAI rate limit or quota reached. Try again shortly.');
  if (e instanceof OpenAI.APIError) return new Error(`OpenAI API error ${e.status ?? ''}: ${e.message}`);
  return e instanceof Error ? e : new Error(String(e));
}
