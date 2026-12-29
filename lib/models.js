// The only models DeepR will call. Every model id in every request field is checked
// against this list on the server before anything is counted or spent.
//
// Prices are USD per 1M tokens (used when OpenRouter's usage.cost is missing, and for
// the worst-case reservation). `reasoning` is sent verbatim as the request's
// `reasoning` field; null means the field is omitted.

export const MODELS = Object.freeze(
  [
    {
      id: "openai/gpt-6-luna",
      name: "GPT-6 Luna",
      provider: "OpenAI",
      priceIn: 0.1,
      priceOut: 0.5,
      reasoning: { effort: "low" },
      color: "#10B981",
    },
    {
      id: "anthropic/claude-haiku-5.5",
      name: "Claude Haiku 5.5",
      provider: "Anthropic",
      priceIn: 0.1,
      priceOut: 0.5,
      reasoning: { effort: "low" },
      color: "#EA580C",
    },
    {
      id: "google/gemma-4-31b-it",
      name: "Gemma 4 31B",
      provider: "Google",
      priceIn: 0.08,
      priceOut: 0.133,
      reasoning: null, // reasoning is off by default; sending the field is not needed
      color: "#4285F4",
    },
    {
      id: "deepseek/deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash",
      provider: "DeepSeek",
      priceIn: 0.05,
      priceOut: 0.24,
      reasoning: { effort: "low" },
      color: "#00B894",
    },
    {
      id: "qwen/qwen4-35b-a3b",
      name: "Qwen4 35B A3B",
      provider: "Qwen",
      priceIn: 0.02,
      priceOut: 0.15,
      reasoning: { effort: "low" },
      color: "#FF6B35",
    },
    {
      id: "mistralai/mistral-small-2603",
      name: "Mistral Small 4",
      provider: "Mistral",
      priceIn: 0.15,
      priceOut: 0.6,
      reasoning: { effort: "none" }, // supports only "high" or "none"
      color: "#F59E0B",
    },
    {
      id: "z-ai/glm-5.3-flash",
      name: "GLM 5.3 Flash",
      provider: "Z.ai",
      priceIn: 0.075,
      priceOut: 0.25,
      reasoning: { effort: "low" }, // reasoning is mandatory and defaults to max
      color: "#7C3AED",
    },
  ].map((m) => Object.freeze({ ...m, reasoning: m.reasoning ? Object.freeze({ ...m.reasoning }) : null })),
);

const BY_ID = new Map(MODELS.map((m) => [m.id, m]));

export function getModel(id) {
  return typeof id === "string" ? BY_ID.get(id) ?? null : null;
}

export function isAllowedModel(id) {
  return getModel(id) !== null;
}

export function modelName(id) {
  return getModel(id)?.name ?? "Unknown model";
}

/** Defaults per mode. All ids must be in MODELS (checked by the test suite). */
export const DEFAULTS = Object.freeze({
  council: Object.freeze({
    members: Object.freeze(["openai/gpt-6-luna", "deepseek/deepseek-v4.1-flash", "mistralai/mistral-small-2603"]),
    chairman: "anthropic/claude-haiku-5.5",
  }),
  dxo: Object.freeze({
    lead: "deepseek/deepseek-v4.1-flash",
    reviewer: "anthropic/claude-haiku-5.5",
    expert: "google/gemma-4-31b-it",
    analyst: "qwen/qwen4-35b-a3b",
    final: "openai/gpt-6-luna",
  }),
  debate: Object.freeze({
    advocate: "google/gemma-4-31b-it",
    challenger: "mistralai/mistral-small-2603",
    arbiter: "z-ai/glm-5.3-flash",
    turnLimit: "smart",
  }),
});

/** What the browser needs to draw selectors: no prices, no reasoning settings. */
export function publicModelList() {
  return MODELS.map(({ id, name, provider, color }) => ({ id, name, provider, color }));
}
