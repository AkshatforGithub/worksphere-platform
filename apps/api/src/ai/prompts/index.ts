import { assistantV1 } from "./assistant.v1.js";

/**
 * Prompt templates by version. A new wording is added as a new version, never
 * edited in place, so every stored answer can be traced to its exact prompt.
 */
export const PROMPTS = { [assistantV1.version]: assistantV1 } as const;
export type PromptVersion = keyof typeof PROMPTS;
export const ACTIVE_ASSISTANT_PROMPT: PromptVersion = "assistant.v1";
