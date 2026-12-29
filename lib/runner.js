import { getModel } from "./models.js";
import { UpstreamError, actualUsd, buildRequestBody, callModel, usdFor, worstCaseUsd } from "./openrouter.js";
import { plannedModels } from "./modes.js";

/** Hard cap on model calls in one run, retries included. */
export const MAX_CALLS_PER_RUN = 16;

/** How a failed call is described to the user, after the model's name. */
export const CALL_FAILURE_TEXT = Object.freeze({
  timeout: "did not respond in time",
  empty: "returned an empty reply",
  rate_limited: "is rate-limited by the provider right now",
  http: "is unavailable right now",
  network: "could not be reached",
  bad_json: "sent a reply that could not be read",
  budget: "was skipped because today's demo budget is used up",
  limit: "was skipped because this run reached its call limit",
  aborted: "was cancelled",
});

/** Prompt-template overhead allowed for in the up-front estimate, in bytes. */
const TEMPLATE_BYTES = 3000;

/**
 * Worst-case USD for a whole run, reserved before the first call: every planned call
 * at full max_tokens, with an input bound of question + template + the largest stage
 * input (3 UTF-8 bytes per UTF-16 unit is the worst case).
 */
export function estimateRunUsd(mode, input, cfg) {
  const inputTokens = Buffer.byteLength(input.question, "utf8") + TEMPLATE_BYTES + cfg.maxStageInputChars * 3;
  return plannedModels(mode, input).reduce((sum, id) => sum + usdFor(id, inputTokens, cfg.maxTokens), 0);
}

/**
 * Build ctx.call for one run. Each call: commit its worst case on the run's budget
 * ticket, call the model, settle the actual cost. An empty reply is retried once
 * (only if the budget allows it). Never throws for upstream problems; resolves to
 * { ok: true, text } or { ok: false, kind, message }.
 */
export function makeCaller({ cfg, apiKey, fetchImpl, budget, ticket, signal, log, stats, now = Date.now }) {
  return async function call(modelId, system, user) {
    if (!getModel(modelId)) throw new Error("model not in allowlist"); // validated earlier; defence in depth
    const body = buildRequestBody(
      modelId,
      [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      cfg.maxTokens,
    );
    const worst = worstCaseUsd(body);
    const fail = (kind) => ({ ok: false, kind, message: CALL_FAILURE_TEXT[kind] ?? CALL_FAILURE_TEXT.http });

    for (let attempt = 1; attempt <= 2; attempt++) {
      if (signal.aborted) return fail("aborted");
      if (stats.calls >= MAX_CALLS_PER_RUN) return fail("limit");
      if (!budget.beginCall(ticket, worst)) {
        log({ event: "call", model: modelId, attempt, ok: false, error: "budget" });
        return fail("budget");
      }
      stats.calls += 1;
      const started = now();
      try {
        const { text, usage } = await callModel({
          fetchImpl,
          baseUrl: cfg.baseUrl,
          apiKey,
          body,
          timeoutMs: cfg.callTimeoutMs,
          signal,
        });
        const cost = actualUsd(modelId, usage);
        budget.endCall(ticket, worst, cost);
        log({
          event: "call",
          model: modelId,
          attempt,
          ok: true,
          ms: now() - started,
          prompt_tokens: usage?.prompt_tokens ?? null,
          completion_tokens: usage?.completion_tokens ?? null,
          cost_usd: cost,
        });
        return { ok: true, text };
      } catch (err) {
        if (!(err instanceof UpstreamError)) throw err;
        // An empty reply was still generated (and billed): use its usage when given.
        if (err.kind === "empty") budget.endCall(ticket, worst, actualUsd(modelId, err.usage));
        log({ event: "call", model: modelId, attempt, ok: false, error: err.kind, upstream_status: err.status, ms: now() - started });
        if (err.kind === "empty" && attempt === 1) continue;
        return fail(err.kind);
      }
    }
    return fail("empty");
  };
}
