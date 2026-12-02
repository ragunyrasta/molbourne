/** A tool call requested by the model, in provider-neutral form. */
export interface ToolCall {
  /** The provider's call ID, sent back with the result (Gemini may omit it). */
  id?: string;
  name: string;
  args: Record<string, unknown>;
  /** Set when the provider sent arguments that weren't valid JSON. */
  argsError?: string;
}

export interface ToolResult {
  call: ToolCall;
  output: Record<string, unknown>;
}

/** One model reply: tool calls to run, or (when there are none) the final text. */
export interface ModelTurn {
  calls: ToolCall[];
  text: string;
}

/** A conversation with one provider and model; each adapter keeps history in its provider's format. */
export interface ProviderSession {
  send(text: string): Promise<ModelTurn>;
  sendToolResults(results: ToolResult[]): Promise<ModelTurn>;
}

export type CreateSession = (apiKey: string, model: string) => ProviderSession;

/** JSON Schema for a tool's arguments; the subset all three providers accept. A type alias (not an
 * interface) so it satisfies the SDKs' index-signature schema types. */
export type ToolParameters = {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
};

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameters;
}
