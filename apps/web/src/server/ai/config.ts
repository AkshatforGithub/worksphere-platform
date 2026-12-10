/**
 * Assistant configuration, read from the environment on the server only.
 *
 *   AI_PROVIDER   off (default) | fake | openai-compatible
 *   AI_BASE_URL   OpenAI-compatible endpoint, default https://api.x.ai/v1 (Grok)
 *   AI_MODEL      model name, required for openai-compatible
 *   AI_API_KEY    provider key, required for openai-compatible
 *
 * "off" removes the assistant from the UI; the rest of WorkSphere is unaffected.
 */
import "server-only";

export type AiProviderName = "off" | "fake" | "openai-compatible";

export type AiConfig = {
  provider: AiProviderName;
  baseUrl: string;
  model: string;
  apiKey: string | null;
  timeoutMs: number;
  maxOutputTokens: number;
};

export function getAiConfig(env: Record<string, string | undefined> = process.env): AiConfig {
  const raw = (env.AI_PROVIDER ?? "off").trim().toLowerCase();
  const provider: AiProviderName = raw === "fake" || raw === "openai-compatible" ? raw : "off";
  return {
    provider,
    baseUrl: (env.AI_BASE_URL ?? "https://api.x.ai/v1").replace(/\/+$/, ""),
    model: env.AI_MODEL ?? (provider === "fake" ? "fake-fixture" : ""),
    apiKey: env.AI_API_KEY || null,
    timeoutMs: Number(env.AI_TIMEOUT_MS ?? 30_000),
    maxOutputTokens: Number(env.AI_MAX_OUTPUT_TOKENS ?? 700),
  };
}

export function isAssistantEnabled(config: AiConfig = getAiConfig()): boolean {
  return config.provider !== "off";
}
