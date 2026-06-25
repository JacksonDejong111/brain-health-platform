import type { LlmClient, LlmRequest, LlmResponse } from "./llm-client.js";

/**
 * Deterministic LLM test double. Returns the queued responses in order, recording the
 * requests it received. Lets the orchestrator (and the API /chat route) be tested
 * end-to-end with no key, no network, and no nondeterminism — and lets a test assert
 * that the engine's decision is authoritative regardless of what the "LLM" says.
 */
export class ScriptedLlmClient implements LlmClient {
  readonly requests: LlmRequest[] = [];
  private queue: LlmResponse[];

  constructor(scripted: LlmResponse[]) {
    this.queue = [...scripted];
  }

  async createMessage(req: LlmRequest): Promise<LlmResponse> {
    this.requests.push(req);
    const next = this.queue.shift();
    if (!next) throw new Error("ScriptedLlmClient: no more scripted responses");
    return next;
  }
}

/** Convenience: a plain-text assistant turn. */
export function textTurn(text: string): LlmResponse {
  return { content: [{ type: "text", text }], stopReason: "end_turn" };
}

/** Convenience: an assistant turn that calls submit_intake with the given input. */
export function toolTurn(name: string, input: unknown, id = "toolu_test"): LlmResponse {
  return { content: [{ type: "tool_use", id, name, input }], stopReason: "tool_use" };
}
