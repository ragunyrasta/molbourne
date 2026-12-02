import { ApiError, GenerateContentResponse, GoogleGenAI, Part } from '@google/genai';
import { SETTINGS_HINT } from '../platform';
import { SYSTEM_PROMPT, TOOLS } from './tools';
import { CreateSession, ModelTurn } from './types';

/** Google Gemini via the Gen AI SDK's chat API, which keeps the history (and thought signatures). */
export const createSession: CreateSession = (apiKey, model) => {
  const chat = new GoogleGenAI({ apiKey }).chats.create({
    model,
    config: {
      systemInstruction: SYSTEM_PROMPT,
      tools: [{
        functionDeclarations: TOOLS.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })),
      }],
    },
  });

  async function send(message: string | Part[]): Promise<ModelTurn> {
    try {
      return toTurn(await chat.sendMessage({ message }));
    } catch (e) {
      throw describeError(e, model);
    }
  }

  return {
    send: text => send(text),
    sendToolResults: results => send(results.map(({ call, output }) => ({
      functionResponse: { id: call.id, name: call.name, response: output },
    }))),
  };
};

function toTurn(response: GenerateContentResponse): ModelTurn {
  const calls = response.functionCalls ?? [];
  if (calls.length > 0) {
    return { calls: calls.map(c => ({ id: c.id, name: c.name ?? '', args: c.args ?? {} })), text: '' };
  }
  // Read .text only when there are no calls; the SDK warns when it skips function-call parts.
  return { calls: [], text: response.text ?? '' };
}

function describeError(e: unknown, model: string): Error {
  if (e instanceof ApiError) {
    if (e.status === 401 || e.status === 403) return new Error(`Gemini rejected the API key (${e.status}). Update it in ${SETTINGS_HINT}.`);
    if (e.status === 404) return new Error(`Gemini has no model '${model}'. Choose another in ${SETTINGS_HINT}.`);
    if (e.status === 429) return new Error('Gemini rate limit or quota reached. Try again shortly.');
    return new Error(`Gemini API error ${e.status}: ${e.message}`);
  }
  return e instanceof Error ? e : new Error(String(e));
}
