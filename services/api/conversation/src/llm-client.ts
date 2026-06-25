/**
 * LLM client abstraction (Brief v2 constraint 4: "the LLM is conversational
 * scaffolding, not the decision engine"). The orchestrator depends only on this
 * interface, so the deterministic flow can be tested with a scripted fake and the
 * Anthropic SDK stays isolated in one file. LLM output is treated as untrusted for
 * any decision — the engine, never the LLM, sets the tier.
 */
export interface LlmToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface LlmTextBlock {
  type: "text";
  text: string;
}
export interface LlmToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}
export interface LlmToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}
export type LlmContentBlock = LlmTextBlock | LlmToolUseBlock | LlmToolResultBlock;

export interface LlmMessage {
  role: "user" | "assistant";
  content: string | LlmContentBlock[];
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tools: LlmToolDefinition[];
}

export interface LlmResponse {
  content: LlmContentBlock[];
  stopReason: string;
}

export interface LlmClient {
  createMessage(req: LlmRequest): Promise<LlmResponse>;
}

/** Extract the concatenated text of an assistant response. */
export function responseText(res: LlmResponse): string {
  return res.content
    .filter((b): b is LlmTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

/** First tool_use block for the named tool, if any. */
export function findToolUse(res: LlmResponse, name: string): LlmToolUseBlock | undefined {
  return res.content.find(
    (b): b is LlmToolUseBlock => b.type === "tool_use" && b.name === name,
  );
}
