import { z } from "zod";
import type { LlmToolDefinition } from "./llm-client.js";

/**
 * Lets the LLM ask a question whose answer is CONSTRAINED (a fixed set of choices, a date, or a
 * number) so the client can render the right control — a dropdown, a date picker, a number box —
 * instead of free text. This reduces error and effort, which matters because some users may have
 * cognitive difficulty. The LLM still owns the choice labels and interprets the answer back into
 * the structured intake codes; the client only renders what the tool provides and sends the
 * chosen value back as the next message.
 */
export const askUserInputSchema = z.object({
  kind: z.enum(["select", "date", "number", "text"]),
  /** Choices for kind=select — plain-language labels the LLM will interpret. */
  options: z.array(z.string()).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  placeholder: z.string().optional(),
});

export const askUserSchema = z.object({
  message: z.string().min(1),
  input: askUserInputSchema,
});

export type AskUserInput = z.infer<typeof askUserSchema>;
export type InputSpec = z.infer<typeof askUserInputSchema>;

export const ASK_USER_TOOL: LlmToolDefinition = {
  name: "ask_user",
  description:
    "Ask a question whose answer is CONSTRAINED, so the app shows the right input control instead " +
    "of a free-text box. Use it for: age or years of education (kind 'number'); a date (kind " +
    "'date'); yes/no, multiple-choice, or sex (kind 'select' with `options`). For open-ended " +
    "questions, just reply with plain text instead of calling this tool.",
  input_schema: {
    type: "object",
    properties: {
      message: { type: "string", description: "The question to show, in plain, warm language." },
      input: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["select", "date", "number", "text"] },
          options: {
            type: "array",
            items: { type: "string" },
            description: "Choices for kind=select — short plain-language labels you will interpret.",
          },
          min: { type: "number", description: "Minimum for kind=number." },
          max: { type: "number", description: "Maximum for kind=number." },
          placeholder: { type: "string" },
        },
        required: ["kind"],
      },
    },
    required: ["message", "input"],
  },
};
