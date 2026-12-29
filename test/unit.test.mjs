import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, MODELS, isAllowedModel } from "../lib/models.js";
import { buildRequestBody, worstCaseUsd, actualUsd } from "../lib/openrouter.js";
import { validateRun } from "../lib/validate.js";
import { loadConfig } from "../lib/config.js";
import { parseChairmanReply, parseConvergence, parseJsonObject, parseMemberReply, clip } from "../lib/parse.js";
import { DailyBudget } from "../lib/budget.js";
import { RateLimiter } from "../lib/ratelimit.js";

const cfg = loadConfig({ env: {} });

const EXPECTED = [
  ["openai/gpt-6-luna", "GPT-6 Luna", 0.1, 0.5, { effort: "low" }],
  ["anthropic/claude-haiku-5.5", "Claude Haiku 5.5", 0.1, 0.5, { effort: "low" }],
  ["google/gemma-4-31b-it", "Gemma 4 31B", 0.08, 0.133, null],
  ["deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", 0.05, 0.24, { effort: "low" }],
  ["qwen/qwen4-35b-a3b", "Qwen4 35B A3B", 0.02, 0.15, { effort: "low" }],
  ["mistralai/mistral-small-2603", "Mistral Small 4", 0.15, 0.6, { effort: "none" }],
  ["z-ai/glm-5.3-flash", "GLM 5.3 Flash", 0.075, 0.25, { effort: "low" }],
];

test("exactly the seven allowlisted models, with names and prices", () => {
  assert.deepEqual(
    MODELS.map((m) => [m.id, m.name, m.priceIn, m.priceOut, m.reasoning]),
    EXPECTED,
  );
});

test("request body per model: reasoning setting, max_tokens, usage, no temperature", () => {
  for (const [id, , , , reasoning] of EXPECTED) {
    const body = buildRequestBody(id, [{ role: "user", content: "hi" }], 4096);
    assert.equal(body.model, id);
    assert.equal(body.max_tokens, 4096);
    assert.deepEqual(body.usage, { include: true });
    assert.equal("temperature" in body, false, id);
    assert.equal("response_format" in body, false, id);
    if (reasoning === null) assert.equal("reasoning" in body, false, `${id} must omit reasoning`);
    else assert.deepEqual(body.reasoning, reasoning, id);
  }
  assert.throws(() => buildRequestBody("openai/gpt-4o", [], 10));
});

test("defaults: council as specified, every default id allowlisted", () => {
  assert.deepEqual([...DEFAULTS.council.members], ["openai/gpt-6-luna", "deepseek/deepseek-v4.1-flash", "mistralai/mistral-small-2603"]);
  assert.equal(DEFAULTS.council.chairman, "anthropic/claude-haiku-5.5");
  for (const id of [...Object.values(DEFAULTS.dxo), DEFAULTS.debate.advocate, DEFAULTS.debate.challenger, DEFAULTS.debate.arbiter]) {
    assert.ok(isAllowedModel(id), id);
  }
});

test("validation: model ids outside the allowlist are rejected in every field of every mode", () => {
  const bad = "openai/gpt-4o";
  const q = "Question?";
  const cases = [
    ["council", { question: q, members: [bad, "openai/gpt-6-luna"] }],
    ["council", { question: q, members: ["openai/gpt-6-luna", "z-ai/glm-5.3-flash"], chairman: bad }],
    ["council", { question: q, members: ["openai/gpt-6-luna", 7] }],
    ...["lead", "reviewer", "expert", "analyst", "final"].map((r) => ["dxo", { question: q, roles: { [r]: bad } }]),
    ...["advocate", "challenger", "arbiter"].map((r) => ["debate", { question: q, roles: { [r]: bad } }]),
  ];
  for (const [mode, payload] of cases) {
    assert.deepEqual(validateRun(mode, payload, cfg), { ok: false, code: "bad_model" }, `${mode} ${JSON.stringify(payload)}`);
  }
  // unknown fields, bad shapes, counts
  assert.equal(validateRun("council", { question: q, model: bad }, cfg).code, "bad_request");
  assert.equal(validateRun("dxo", { question: q, roles: { boss: "openai/gpt-6-luna" } }, cfg).code, "bad_request");
  assert.equal(validateRun("debate", { question: q, roles: ["openai/gpt-6-luna"] }, cfg).code, "bad_request");
  assert.equal(validateRun("council", { question: q, members: ["openai/gpt-6-luna"] }, cfg).code, "bad_members");
  assert.equal(
    validateRun("council", { question: q, members: ["openai/gpt-6-luna", "openai/gpt-6-luna"] }, cfg).code,
    "bad_members",
  );
  assert.equal(
    validateRun("council", { question: q, members: MODELS.slice(0, 5).map((m) => m.id) }, cfg).code,
    "bad_members",
  );
  assert.equal(validateRun("debate", { question: q, turnLimit: 4 }, cfg).code, "bad_turns");
  assert.equal(validateRun("debate", { question: q, turnLimit: "smart" }, cfg).ok, true);
  assert.equal(validateRun("debate", { question: q, turnLimit: "2" }, cfg).input.turnLimit, 2);
  assert.equal(validateRun("council", { question: "   " }, cfg).code, "empty");
  assert.equal(validateRun("council", { question: "x".repeat(2001) }, cfg).code, "too_long");
  assert.equal(validateRun("council", { question: "x".repeat(2000) }, cfg).ok, true);
  assert.equal(validateRun("other", { question: q }, cfg).code, "bad_request");
});

test("config: DEEPR_* overrides and bad values refuse to start", () => {
  const c = loadConfig({
    env: { DEEPR_DAILY_BUDGET_USD: "0.5", DEEPR_RATE_PER_WINDOW: "3", DEEPR_BASE_URL: "http://127.0.0.1:1/v1/" },
  });
  assert.equal(c.dailyBudgetUsd, 0.5);
  assert.equal(c.ratePerWindow, 3);
  assert.equal(c.baseUrl, "http://127.0.0.1:1/v1");
  assert.equal(loadConfig({ env: {} }).baseUrl, "https://openrouter.ai/api/v1");
  assert.throws(() => loadConfig({ env: { DEEPR_DAILY_BUDGET_USD: "lots" } }));
  assert.throws(() => loadConfig({ env: { DEEPR_RATE_PER_DAY: "2.5" } }));
  assert.throws(() => loadConfig({ env: { DEEPR_BASE_URL: "ftp://x" } }));
  assert.deepEqual(loadConfig({ env: { DEEPR_ALLOWED_ORIGINS: "http://127.0.0.1:8080, https://Example.com" } }).allowedOrigins, [
    "http://127.0.0.1:8080",
    "https://example.com",
  ]);
});

test("cost: usage.cost preferred, tokens x price otherwise, worst case bounds both", () => {
  const body = buildRequestBody("mistralai/mistral-small-2603", [{ role: "user", content: "abc" }], 4096);
  const worst = worstCaseUsd(body);
  assert.ok(worst >= (4096 * 0.6) / 1e6);
  assert.equal(actualUsd("mistralai/mistral-small-2603", { cost: 0.00042 }), 0.00042);
  assert.equal(actualUsd("mistralai/mistral-small-2603", { prompt_tokens: 1000, completion_tokens: 1000 }), (1000 * 0.15 + 1000 * 0.6) / 1e6);
  assert.equal(actualUsd("mistralai/mistral-small-2603", {}), null);
  assert.equal(actualUsd("mistralai/mistral-small-2603", null), null);
});

test("parsing tolerates fenced, wrapped and imperfect JSON, and never yields empty fields", () => {
  assert.deepEqual(parseJsonObject('```json\n{"a": 1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonObject('Sure! Here it is: {"a": 1,} Hope that helps.'), { a: 1 });
  assert.equal(parseJsonObject("no json here"), null);

  const m1 = parseMemberReply('{"summary":"S","reasoning":["r1","r2"],"confidence":"85%"}', 1000);
  assert.deepEqual(m1, { summary: "S", reasoning: "- r1\n- r2", confidence: 85 });
  const m2 = parseMemberReply("# Heading\n\nPlain answer paragraph.\n\nMore.", 1000);
  assert.equal(m2.summary, "Heading");
  assert.ok(m2.reasoning.includes("Plain answer paragraph."));
  assert.equal(m2.confidence, null);
  const m3 = parseMemberReply('{"reasoning":"only reasoning"}', 1000);
  assert.equal(m3.summary, "only reasoning");

  const c1 = parseChairmanReply("Final words without JSON.", 1000);
  assert.equal(c1.finalDecision, "Final words without JSON.");
  assert.deepEqual(c1.agreements, []);
  const c2 = parseChairmanReply('{"finalDecision":"FD","consensusScore":140,"agreements":["a"],"disagreements":"x"}', 1000);
  assert.equal(c2.consensusScore, 100);
  assert.deepEqual(c2.disagreements, []);

  const v = parseConvergence("Text\n[CONVERGENCE: YES - done now]");
  assert.deepEqual(v, { converged: true, reason: "done now", text: "Text" });
  assert.equal(parseConvergence("[CONVERGENCE: NO - more]").converged, false);
  assert.equal(parseConvergence("none").converged, null);
  assert.ok(clip("x".repeat(100), 50).length <= 50);
});

test("budget: run cap, spend cap, per-call commit/settle, rollover", () => {
  let t = Date.parse("2026-12-28T12:00:00Z");
  const b = new DailyBudget({ maxRuns: 2, maxSpendUsd: 0.01, now: () => t });
  const t1 = b.startRun(0.004);
  assert.ok(!t1.error);
  assert.equal(b.beginCall(t1, 0.003), true);
  b.endCall(t1, 0.003, 0.0001);
  assert.equal(b.beginCall(t1, 0.003), true); // within reservation
  // timed out: keeps worst case
  assert.equal(b.beginCall(t1, 0.005), true); // grows the reservation
  b.finishRun(t1);
  assert.ok(Math.abs(b.snapshot().spendUsd - 0.0081) < 1e-12);
  assert.deepEqual(b.startRun(0.005), { error: "spend" });
  const t2 = b.startRun(0.001);
  assert.ok(!t2.error);
  b.finishRun(t2);
  assert.deepEqual(b.startRun(0), { error: "runs" });
  t += 24 * 3600 * 1000;
  assert.ok(!b.startRun(0.001).error);
});

test("rate limiter: sliding window and daily cap", () => {
  let t = Date.parse("2026-12-28T00:00:00Z");
  const rl = new RateLimiter({ perWindow: 2, windowMs: 600_000, perDay: 3, now: () => t });
  assert.ok(rl.check("a").ok);
  assert.ok(rl.check("a").ok);
  const r = rl.check("a");
  assert.equal(r.reason, "window");
  assert.ok(r.retryAfterSec > 0);
  t += 600_000;
  assert.ok(rl.check("a").ok);
  t += 600_000;
  assert.equal(rl.check("a").reason, "day");
  assert.ok(rl.check("b").ok);
});
