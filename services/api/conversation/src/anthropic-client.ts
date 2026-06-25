import Anthropic from "@anthropic-ai/sdk";
import type { LlmClient, LlmContentBlock, LlmRequest, LlmResponse } from "./llm-client.js";

/**
 * Real LLM client over the Anthropic API. The ONLY file that imports the SDK, so the
 * orchestrator and its tests never need a key or network.
 *
 * Model: Sonnet-class per Brief v2 ("LLM via the Anthropic API (Sonnet-class for
 * latency/cost)") — this is the brief explicitly naming a non-default model. The bot is
 * I/O only; it never decides the tier, so a fast, cheap model is the right fit. Thinking
 * is left off to minimize conversational latency.
 */
export class AnthropicLlmClient implements LlmClient {
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly maxTokens: number;

  constructor(opts: { apiKey?: string; model?: string; maxTokens?: number } = {}) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
    this.model = opts.model ?? "claude-sonnet-4-6";
    this.maxTokens = opts.maxTokens ?? 1024;
  }

  async createMessage(req: LlmRequest): Promise<LlmResponse> {
    const res = await this.client.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      system: req.system,
      tools: req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.input_schema as Anthropic.Tool.InputSchema,
      })),
      messages: req.messages as unknown as Anthropic.MessageParam[],
    });

    const content: LlmContentBlock[] = [];
    for (const block of res.content) {
      if (block.type === "text") content.push({ type: "text", text: block.text });
      else if (block.type === "tool_use") {
        content.push({ type: "tool_use", id: block.id, name: block.name, input: block.input });
      }
    }
    return { content, stopReason: res.stop_reason ?? "end_turn" };
  }
}
