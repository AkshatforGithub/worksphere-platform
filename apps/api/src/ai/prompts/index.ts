import { assistantV1 } from "./assistant.v1.js";
import { assistantV2 } from "./assistant.v2.js";
import { assistantV3 } from "./assistant.v3.js";

/**
 * Prompt templates by version. A new wording is added as a new version, never
 * edited in place, so every stored answer can be traced to its exact prompt.
 */
export const PROMPTS = { [assistantV1.version]: assistantV1, [assistantV2.version]: assistantV2, [assistantV3.version]: assistantV3 } as const;
export type PromptVersion = keyof typeof PROMPTS;
export const ACTIVE_ASSISTANT_PROMPT: PromptVersion = "assistant.v3";
