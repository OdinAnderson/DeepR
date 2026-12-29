import { getModel } from "./models.js";

/** A failed model call. `kind` is a short class name safe to log and to show. */
export class UpstreamError extends Error {
  constructor(kind, status = null) {
    super(`upstream ${kind}`);
    this.name = "UpstreamError";
    // "http" | "rate_limited" | "timeout" | "aborted" | "network" | "bad_json" | "empty" | "budget"
    this.kind = kind;
    this.status = status;
  }
}

/**
 * The OpenRouter chat/completions body: model, messages, max_tokens, the model's
 * reasoning setting (omitted when null) and usage accounting. No temperature.
 */
export function buildRequestBody(modelId, messages, maxTokens) {
  const model = getModel(modelId);
  if (!model) throw new Error("model not in allowlist");
  const body = {
    model: model.id,
    messages: messages.map(({ role, content }) => ({ role, content })),
    max_tokens: maxTokens,
    usage: { include: true },
  };
  if (model.reasoning) body.reasoning = { ...model.reasoning };
  return body;
}

/** USD for a token count at the model's list prices. */
export function usdFor(modelId, promptTokens, completionTokens) {
  const m = getModel(modelId);
  return (promptTokens * m.priceIn + completionTokens * m.priceOut) / 1e6;
}

/**
 * Upper bound for one call. Byte-level tokenizers never produce more tokens than UTF-8
 * bytes, so bytes (plus per-message overhead) bound the input; max_tokens bounds the
 * output, reasoning included.
 */
export function worstCaseUsd(body) {
  let inputTokens = 32;
  for (const m of body.messages) inputTokens += Buffer.byteLength(m.content, "utf8") + 8;
  return usdFor(body.model, inputTokens, body.max_tokens);
}

/** Actual cost: OpenRouter's usage.cost when present, else tokens x list price, else null. */
export function actualUsd(modelId, usage) {
  if (!usage) return null;
  if (typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0) return usage.cost;
  const p = usage.prompt_tokens;
  const c = usage.completion_tokens;
  if (Number.isInteger(p) && p >= 0 && Number.isInteger(c) && c >= 0) return usdFor(modelId, p, c);
  return null;
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    // Some providers return content parts; keep only the text ones.
    return content
      .map((part) => (part && typeof part.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

/**
 * POST {baseUrl}/chat/completions. Resolves to { text, usage } or throws UpstreamError.
 * The call is aborted after timeoutMs or when `signal` (the run's) aborts. Upstream
 * response bodies are never surfaced or logged.
 */
export async function callModel({ fetchImpl = globalThis.fetch, baseUrl, apiKey, body, timeoutMs, signal }) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onRunAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onRunAbort, { once: true });
  }
  const failKind = () => (timedOut ? "timeout" : "aborted");

  try {
    let res;
    try {
      res = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "HTTP-Referer": "https://beachmonkey.ai/deepr/",
          "X-Title": "DeepR",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: "error",
      });
    } catch {
      throw new UpstreamError(controller.signal.aborted ? failKind() : "network");
    }

    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      throw new UpstreamError(res.status === 429 ? "rate_limited" : "http", res.status);
    }

    let data;
    try {
      data = await res.json();
    } catch {
      throw new UpstreamError(controller.signal.aborted ? failKind() : "bad_json", res.status);
    }
    // OpenRouter can report a provider failure inside a 200 body.
    if (data && data.error && !data.choices) throw new UpstreamError("http", res.status);

    const text = contentText(data?.choices?.[0]?.message?.content).trim();
    const usage = data && typeof data.usage === "object" ? data.usage : null;
    if (!text) throw Object.assign(new UpstreamError("empty", res.status), { usage });
    return { text, usage };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onRunAbort);
  }
}
