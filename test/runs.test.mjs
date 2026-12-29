// End-to-end runs over HTTP against a fake OpenRouter: SSE for all three modes,
// request shape, partial failures, empty replies, timeouts, aborts.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, MODELS } from "../lib/models.js";
import { ROUTES, TEST_KEY, defaultReply, postRun, startApp, startFake } from "./helpers/fake.mjs";

let fake;
before(async () => {
  fake = await startFake();
});
after(async () => {
  await fake.close();
});

const reset = (handler) => fake.reset(handler);

const types = (events) => events.map((e) => e.type);
const last = (events) => events[events.length - 1];

test("council: streams members and chairman, final fields present, friendly names", async () => {
  reset();
  const s = await startApp({ fake });
  try {
    const r = await postRun(s.url, ROUTES.council, { question: "Should we use Postgres?" });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /^text\/event-stream/);
    assert.equal(r.headers.get("x-accel-buffering"), "no");
    assert.match(r.headers.get("cache-control"), /no-transform/);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
    const t = types(r.events);
    assert.equal(t[0], "start");
    assert.equal(t.filter((x) => x === "member").length, 3);
    assert.ok(t.includes("chairman"));
    assert.equal(last(r.events).type, "complete");
    const done = last(r.events);
    assert.equal(done.members.length, 3);
    for (const m of done.members) {
      assert.ok(m.summary && m.reasoning, "member fields present");
      assert.ok(MODELS.some((x) => x.name === m.name), "friendly name");
      assert.equal(m.confidence, 80);
    }
    assert.match(done.chairman.finalDecision, /Chairman anthropic\/claude-haiku-5.5 decides/);
    assert.equal(done.chairman.modelName, "Claude Haiku 5.5");
    assert.equal(done.chairman.consensusScore, 77);
    assert.deepEqual(done.chairman.agreements, ["A1"]);
    // Upstream calls: 3 members then 1 chairman, with the shared key.
    assert.equal(fake.requests.length, 4);
    assert.deepEqual(fake.requests.slice(0, 3).map((q) => q.body.model).sort(), [...DEFAULTS.council.members].sort());
    assert.equal(fake.requests[3].body.model, DEFAULTS.council.chairman);
    assert.ok(fake.requests.every((q) => q.auth === `Bearer ${TEST_KEY}` && q.url === "/api/v1/chat/completions"));
  } finally {
    await s.close();
  }
});

test("reasoning params per model as sent upstream (all seven)", async () => {
  reset();
  const s = await startApp({ fake, config: { maxConcurrentRuns: 4 } });
  try {
    await postRun(s.url, ROUTES.council, {
      question: "q",
      members: ["openai/gpt-6-luna", "google/gemma-4-31b-it", "deepseek/deepseek-v4.1-flash", "qwen/qwen4-35b-a3b"],
      chairman: "anthropic/claude-haiku-5.5",
    });
    await postRun(s.url, ROUTES.debate, {
      question: "q",
      turnLimit: 1,
      roles: { advocate: "mistralai/mistral-small-2603", challenger: "z-ai/glm-5.3-flash", arbiter: "google/gemma-4-31b-it" },
    });
    const seen = new Map(fake.requests.map((q) => [q.body.model, q.body]));
    assert.equal(seen.size, 7);
    for (const m of MODELS) {
      const body = seen.get(m.id);
      assert.equal(body.max_tokens, 4096);
      assert.deepEqual(body.usage, { include: true });
      assert.equal("temperature" in body, false);
      if (m.reasoning) assert.deepEqual(body.reasoning, m.reasoning, m.id);
      else assert.equal("reasoning" in body, false, m.id);
      assert.equal(body.messages[0].role, "system");
      assert.equal(body.messages[1].role, "user");
    }
    assert.deepEqual(seen.get("mistralai/mistral-small-2603").reasoning, { effort: "none" });
  } finally {
    await s.close();
  }
});

test("dxo: five stages stream in order with final fields", async () => {
  reset();
  const s = await startApp({ fake });
  try {
    const r = await postRun(s.url, ROUTES.dxo, { question: "Expand to Europe?" });
    assert.equal(r.status, 200);
    const roles = r.events.filter((e) => e.type === "role").map((e) => e.key);
    assert.deepEqual(roles, ["leadResearcher", "criticalReviewer", "domainExpert", "dataAnalyst", "finalDecision"]);
    const done = last(r.events);
    assert.equal(done.type, "complete");
    for (const key of roles) {
      assert.ok(done.results[key].content.length > 0);
      assert.ok(done.results[key].modelName);
    }
    assert.equal(done.results.finalDecision.title, "Synthesized Recommendation");
    assert.deepEqual(
      fake.requests.map((q) => q.body.model),
      ["lead", "reviewer", "expert", "analyst", "final"].map((k) => DEFAULTS.dxo[k]),
    );
    // Later stages see earlier output.
    assert.match(fake.requests[4].body.messages[1].content, /Answer from/);
  } finally {
    await s.close();
  }
});

test("debate: fixed rounds and smart convergence, final fields", async () => {
  reset((body) => {
    const sys = body.messages[0].content;
    if (sys.includes("You are the Arbiter")) {
      const round = /round (\d) of/.exec(sys)?.[1];
      return { content: round === "2" ? "Settled.\n[CONVERGENCE: YES - good]" : "Not yet.\n[CONVERGENCE: NO - more]" };
    }
    return {};
  });
  const s = await startApp({ fake });
  try {
    const smart = await postRun(s.url, ROUTES.debate, { question: "Remote work?", turnLimit: "smart" });
    const done = last(smart.events);
    assert.equal(done.type, "complete");
    assert.equal(done.cycles.length, 2);
    assert.equal(done.final_output, "Settled.");
    assert.equal(done.summary, "Completed 2 debate rounds.");
    assert.match(done.stop_reason, /good/);
    assert.equal(smart.events.filter((e) => e.type === "cycle_complete").length, 2);
    assert.equal(fake.requests.length, 6);

    reset();
    const fixed = await postRun(s.url, ROUTES.debate, { question: "Remote work?", turnLimit: 1 });
    const d2 = last(fixed.events);
    assert.equal(d2.cycles.length, 1);
    assert.equal(d2.final_output.includes("[CONVERGENCE"), false);
    assert.ok(d2.final_output.length > 0);
    assert.equal(fake.requests.length, 3);
  } finally {
    await s.close();
  }
});

test("partial failure: one council member fails, run continues and shows the error", async () => {
  reset((body) => (body.model === "deepseek/deepseek-v4.1-flash" ? { status: 500 } : {}));
  const s = await startApp({ fake });
  try {
    const r = await postRun(s.url, ROUTES.council, { question: "q" });
    const err = r.events.find((e) => e.type === "member_error");
    assert.equal(err.data.name, "DeepSeek V4.1 Flash");
    assert.equal(err.data.error, "is unavailable right now");
    assert.equal(r.text.includes("SECRET-UPSTREAM-DETAIL"), false, "no raw upstream error");
    assert.equal(last(r.events).type, "complete");
    assert.equal(last(r.events).members.filter((m) => m.error).length, 1);
    assert.match(fake.requests.at(-1).body.messages[1].content, /GPT-6 Luna/);
    assert.equal(fake.requests.at(-1).body.messages[1].content.includes("DeepSeek"), false);
  } finally {
    await s.close();
  }
});

test("too few members left: clean error event, chairman never called", async () => {
  reset((body) => (body.model !== "openai/gpt-6-luna" ? { status: 503 } : {}));
  const s = await startApp({ fake });
  try {
    const r = await postRun(s.url, ROUTES.council, { question: "q" });
    const e = last(r.events);
    assert.equal(e.type, "error");
    assert.match(e.message, /Only 1 of 3 council members answered/);
    assert.equal(fake.requests.some((q) => q.body.model === DEFAULTS.council.chairman), false);
  } finally {
    await s.close();
  }
});

test("final synthesizer failure ends the run with a clear error (dxo and council)", async () => {
  reset((body) => (body.model === DEFAULTS.dxo.final ? { status: 429 } : {}));
  const s = await startApp({ fake });
  try {
    const r = await postRun(s.url, ROUTES.dxo, { question: "q" });
    const e = last(r.events);
    assert.equal(e.type, "error");
    assert.match(e.message, /Final Decision model \(GPT-6 Luna\) is rate-limited/);

    reset((body) => (body.model === DEFAULTS.council.chairman ? { status: 500 } : {}));
    const c = await postRun(s.url, ROUTES.council, { question: "q" });
    assert.equal(last(c.events).type, "error");
    assert.match(last(c.events).message, /chairman \(Claude Haiku 5.5\)/);
  } finally {
    await s.close();
  }
});

test("dxo middle role failure is shown and the team continues", async () => {
  reset((body) => (body.model === DEFAULTS.dxo.expert ? { status: 500 } : {}));
  const s = await startApp({ fake });
  try {
    const r = await postRun(s.url, ROUTES.dxo, { question: "q" });
    const err = r.events.find((e) => e.type === "role_error");
    assert.equal(err.key, "domainExpert");
    assert.equal(last(r.events).type, "complete");
    assert.ok(last(r.events).results.domainExpert.error);
  } finally {
    await s.close();
  }
});

test("debate later-round failure stops early with the last verdict", async () => {
  reset((body, ctx) => {
    const sys = body.messages[0].content;
    if (sys.includes("Challenger") && ctx.count(body.model) >= 2) return { status: 500 };
    if (sys.includes("You are the Arbiter")) return { content: "Verdict.\n[CONVERGENCE: NO - more]" };
    return {};
  });
  const s = await startApp({ fake });
  try {
    const r = await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 3 });
    const done = last(r.events);
    assert.equal(done.type, "complete");
    assert.equal(done.cycles.length, 1);
    assert.equal(done.final_output, "Verdict.");
    assert.match(done.stop_reason, /Stopped after round 1/);
    assert.ok(r.events.some((e) => e.type === "role_error" && e.role === "challenger"));
  } finally {
    await s.close();
  }
});

test("empty reply: retried once; a second empty reply is that model's failure", async () => {
  reset((body, ctx) => {
    if (body.model === "openai/gpt-6-luna") return { content: "   " };
    if (body.model === "deepseek/deepseek-v4.1-flash" && ctx.count(body.model) === 1) return { content: "" };
    return {};
  });
  const s = await startApp({ fake });
  try {
    const r = await postRun(s.url, ROUTES.council, { question: "q" });
    const calls = (id) => fake.requests.filter((q) => q.body.model === id).length;
    assert.equal(calls("openai/gpt-6-luna"), 2, "one retry, no more");
    assert.equal(calls("deepseek/deepseek-v4.1-flash"), 2);
    const err = r.events.find((e) => e.type === "member_error");
    assert.equal(err.data.name, "GPT-6 Luna");
    assert.equal(err.data.error, "returned an empty reply");
    const ds = last(r.events).members.find((m) => m.name === "DeepSeek V4.1 Flash");
    assert.ok(ds.summary, "retry succeeded");
    assert.equal(last(r.events).type, "complete");
    assert.equal(r.text.includes("No content available"), false);
  } finally {
    await s.close();
  }
});

test("per-call timeout: the model fails, the run carries on", async () => {
  reset((body) => (body.model === "mistralai/mistral-small-2603" ? { hang: true } : {}));
  const s = await startApp({ fake, config: { callTimeoutMs: 300 } });
  try {
    const r = await postRun(s.url, ROUTES.council, { question: "q" });
    const err = r.events.find((e) => e.type === "member_error");
    assert.equal(err.data.error, "did not respond in time");
    assert.equal(last(r.events).type, "complete");
    // Timed-out call is charged its worst case.
    const end = JSON.parse(s.logs.find((l) => l.includes('"run_end"')));
    assert.ok(end.run_cost_usd > (4096 * 0.6) / 1e6 - 1e-12);
  } finally {
    await s.close();
  }
});

test("overall run timeout ends the stream with a readable error", async () => {
  reset(() => ({ hang: true }));
  const s = await startApp({ fake, config: { callTimeoutMs: 10_000, runTimeoutMs: 300 } });
  try {
    const r = await postRun(s.url, ROUTES.dxo, { question: "q" });
    const e = last(r.events);
    assert.equal(e.type, "error");
    assert.equal(e.code, "run_timeout");
    assert.match(e.message, /took longer than/);
  } finally {
    await s.close();
  }
});

test("client disconnect aborts upstream work", async () => {
  reset(() => ({ hang: true }));
  const s = await startApp({ fake });
  try {
    const controller = new AbortController();
    const res = await fetch(`${s.url}${ROUTES.council}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "q" }),
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    await reader.read(); // stream open
    for (let i = 0; i < 100 && fake.requests.length < 3; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(fake.requests.length, 3);
    controller.abort();
    for (let i = 0; i < 200 && (fake.closed.length < 3 || s.app.inFlight > 0); i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(fake.closed.length, 3, "all upstream requests aborted");
    assert.equal(s.app.inFlight, 0);
    assert.ok(s.logs.some((l) => l.includes('"outcome":"client_gone"')));
  } finally {
    await s.close();
  }
});

test("SSE heartbeats are sent while models think", async () => {
  reset(() => ({ delayMs: 250 }));
  const s = await startApp({ fake, config: { heartbeatMs: 40 } });
  try {
    const r = await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 });
    assert.ok(r.comments.filter((c) => c === "ping").length >= 3);
    assert.equal(last(r.events).type, "complete");
  } finally {
    await s.close();
  }
});

test("fenced and wrapped JSON from members still renders fields", async () => {
  reset((body) => {
    const sys = body.messages[0].content;
    if (sys.includes("member of an AI council")) {
      return { content: 'Here you go:\n```json\n{"summary": "Fenced summary", "reasoning": "Fenced reasoning", "confidence": 90,}\n```' };
    }
    if (sys.includes("You chair")) return { content: "Plain prose decision, no JSON." };
    return { content: defaultReply(body) };
  });
  const s = await startApp({ fake });
  try {
    const r = await postRun(s.url, ROUTES.council, { question: "q" });
    const done = last(r.events);
    assert.ok(done.members.every((m) => m.summary === "Fenced summary" && m.confidence === 90));
    assert.equal(done.chairman.finalDecision, "Plain prose decision, no JSON.");
    assert.equal(done.chairman.consensusScore, null);
  } finally {
    await s.close();
  }
});

test("model output fed into later stages is bounded", async () => {
  reset((body) => {
    const sys = body.messages[0].content;
    if (sys.includes("Lead Researcher")) return { content: "L".repeat(50_000) };
    return {};
  });
  const s = await startApp({ fake, config: { maxStageInputChars: 1000, maxOutputChars: 5000 } });
  try {
    const r = await postRun(s.url, ROUTES.dxo, { question: "q" });
    const lead = r.events.find((e) => e.type === "role" && e.key === "leadResearcher");
    assert.ok(lead.data.content.length <= 5000);
    for (const q of fake.requests.slice(1)) assert.ok(q.body.messages[1].content.length < 1000 + 600, "stage input bounded");
  } finally {
    await s.close();
  }
});
