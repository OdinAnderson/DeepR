// Protection: allowlist over HTTP, origin checks, per-IP and global limits,
// budget persistence, concurrency, sizes, missing key, logs, healthz.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROUTES, TEST_KEY, postRun, removeDir, startApp, startFake, tempDir } from "./helpers/fake.mjs";
import { DailyBudget } from "../lib/budget.js";
import { loadConfig } from "../lib/config.js";
import { makeCaller } from "../lib/runner.js";

let fake;
before(async () => {
  fake = await startFake();
});
after(async () => {
  await fake.close();
});

const reset = (handler) => fake.reset(handler);

const BAD = "meta-llama/llama-4-maverick";

test("allowlist: a foreign model id in any field of any mode is a 400 before anything is counted", async () => {
  reset();
  const dir = tempDir();
  const s = await startApp({ fake, stateDir: dir, config: { ratePerWindow: 1 } });
  try {
    const cases = [
      [ROUTES.council, { question: "q", members: [BAD, "openai/gpt-6-luna"] }],
      [ROUTES.council, { question: "q", chairman: BAD }],
      [ROUTES.dxo, { question: "q", roles: { lead: BAD } }],
      [ROUTES.dxo, { question: "q", roles: { final: BAD } }],
      [ROUTES.dxo, { question: "q", roles: { analyst: BAD } }],
      [ROUTES.debate, { question: "q", roles: { advocate: BAD } }],
      [ROUTES.debate, { question: "q", roles: { challenger: BAD } }],
      [ROUTES.debate, { question: "q", roles: { arbiter: BAD } }],
      [ROUTES.debate, { question: "q", model: BAD }],
    ];
    for (const [route, body] of cases) {
      const r = await postRun(s.url, route, body);
      assert.equal(r.status, 400, `${route} ${JSON.stringify(body)}`);
      assert.ok(["bad_model", "bad_request"].includes(r.json.error));
      assert.equal(typeof r.json.message, "string");
    }
    assert.equal(fake.requests.length, 0);
    assert.equal(s.app.budget.snapshot().runs, 0);
    // The per-IP window (1) was not consumed by any of those.
    const ok = await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 });
    assert.equal(ok.status, 200);
  } finally {
    await s.close();
    removeDir(dir);
  }
});

test("cross-origin POSTs are rejected; same-origin and allowed origins pass", async () => {
  reset();
  const s = await startApp({ fake, config: { allowedOrigins: ["http://localhost:5173"] } });
  try {
    const evil = await postRun(s.url, ROUTES.council, { question: "q" }, { headers: { Origin: "https://evil.example" } });
    assert.equal(evil.status, 403);
    assert.equal(evil.json.error, "foreign_origin");
    assert.equal(evil.headers.get("access-control-allow-origin"), null);
    const nul = await postRun(s.url, ROUTES.council, { question: "q" }, { headers: { Origin: "null" } });
    assert.equal(nul.status, 403);
    const site = await postRun(s.url, ROUTES.dxo, { question: "q" }, { headers: { "Sec-Fetch-Site": "cross-site" } });
    assert.equal(site.status, 403);
    assert.equal(fake.requests.length, 0);

    const same = await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 }, { headers: { Origin: s.url, "Sec-Fetch-Site": "same-origin" } });
    assert.equal(same.status, 200);
    const dev = await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 }, { headers: { Origin: "http://localhost:5173" } });
    assert.equal(dev.status, 200);

    const form = await postRun(s.url, ROUTES.council, "question=q", { headers: { "Content-Type": "text/plain" } });
    assert.equal(form.status, 415);
    const get = await fetch(`${s.url}${ROUTES.council}`);
    assert.equal(get.status, 405);
  } finally {
    await s.close();
  }
});

test("security headers on pages and API; no CORS headers", async () => {
  const s = await startApp({ fake });
  try {
    for (const p of ["/", "/api/config", "/healthz"]) {
      const r = await fetch(`${s.url}${p}`);
      assert.match(r.headers.get("content-security-policy"), /default-src 'none'; script-src 'self'/);
      assert.equal(r.headers.get("x-content-type-options"), "nosniff");
      assert.equal(r.headers.get("x-frame-options"), "DENY");
      assert.equal(r.headers.get("access-control-allow-origin"), null);
    }
  } finally {
    await s.close();
  }
});

test("prompt length and body size limits", async () => {
  reset();
  const s = await startApp({ fake });
  try {
    const long = await postRun(s.url, ROUTES.council, { question: "x".repeat(2001) });
    assert.equal(long.status, 400);
    assert.equal(long.json.error, "too_long");
    assert.match(long.json.message, /2000 characters/);
    const empty = await postRun(s.url, ROUTES.dxo, { question: "  " });
    assert.equal(empty.json.error, "empty");
    const big = await postRun(s.url, ROUTES.debate, JSON.stringify({ question: "q", pad: "y".repeat(20_000) }));
    assert.equal(big.status, 413);
    const junk = await postRun(s.url, ROUTES.debate, "{not json");
    assert.equal(junk.status, 400);
    assert.equal(fake.requests.length, 0);
  } finally {
    await s.close();
  }
});

test("per-IP limits: window and daily (client IP from X-Forwarded-For via loopback)", async () => {
  reset();
  let t = Date.parse("2026-12-28T10:00:00Z");
  const s = await startApp({ fake, now: () => t, config: { ratePerWindow: 2, rateWindowMinutes: 10, ratePerDay: 3, dailyRunCap: 100 } });
  const as = (ip) => ({ headers: { "X-Forwarded-For": `203.0.113.9, ${ip}` } });
  const run = (ip) => postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 }, as(ip));
  try {
    assert.equal((await run("198.51.100.1")).status, 200);
    assert.equal((await run("198.51.100.1")).status, 200);
    const third = await run("198.51.100.1");
    assert.equal(third.status, 429);
    assert.equal(third.json.error, "rate_window");
    assert.ok(Number(third.headers.get("retry-after")) > 0);
    assert.equal((await run("198.51.100.2")).status, 200, "another IP is unaffected");
    t += 10 * 60_000;
    assert.equal((await run("198.51.100.1")).status, 200);
    t += 10 * 60_000;
    const day = await run("198.51.100.1");
    assert.equal(day.status, 429);
    assert.equal(day.json.error, "rate_day");
    assert.equal(s.logs.some((l) => l.includes("198.51.100")), false, "no IPs in logs");
  } finally {
    await s.close();
  }
});

test("global daily run cap and spend cap persist across restarts", async () => {
  reset();
  const dir = tempDir();
  const t = Date.parse("2026-12-28T10:00:00Z");
  const cfg = { dailyRunCap: 2, ratePerWindow: 100, ratePerDay: 100 };
  try {
    let s = await startApp({ fake, stateDir: dir, now: () => t, config: cfg });
    assert.equal((await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 })).status, 200);
    await s.close();

    const file = path.join(dir, "budget.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(saved.date, "2026-12-28");
    assert.equal(saved.runs, 1);
    assert.ok(Math.abs(saved.spendUsd - 0.0003) < 1e-9, `three calls at usage.cost 0.0001, got ${saved.spendUsd}`);

    s = await startApp({ fake, stateDir: dir, now: () => t, config: cfg });
    assert.equal((await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 })).status, 200);
    const capped = await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 });
    assert.equal(capped.status, 503);
    assert.equal(capped.json.error, "daily_runs");
    await s.close();

    // Spend cap: a day already near the budget refuses runs whose worst case does not fit.
    writeFileSync(file, JSON.stringify({ date: "2026-12-28", runs: 0, spendUsd: 0.249 }));
    s = await startApp({ fake, stateDir: dir, now: () => t, config: { ...cfg, dailyRunCap: 60 } });
    const broke = await postRun(s.url, ROUTES.council, { question: "q" });
    assert.equal(broke.status, 503);
    assert.equal(broke.json.error, "daily_budget");
    assert.match(broke.json.message, /budget/);
    await s.close();

    // A new UTC day starts fresh.
    s = await startApp({ fake, stateDir: dir, now: () => t + 86_400_000, config: cfg });
    assert.equal((await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 })).status, 200);
    await s.close();
    assert.equal(fake.requests.length, 9);
  } finally {
    removeDir(dir);
  }
});

test("spend uses tokens x price when usage.cost is missing, worst case when usage is missing", async () => {
  const dir = tempDir();
  try {
    reset(() => ({ usage: { prompt_tokens: 1000, completion_tokens: 2000 } }));
    let s = await startApp({ fake, stateDir: dir });
    await postRun(s.url, ROUTES.debate, {
      question: "q",
      turnLimit: 1,
      roles: { advocate: "qwen/qwen4-35b-a3b", challenger: "qwen/qwen4-35b-a3b", arbiter: "qwen/qwen4-35b-a3b" },
    });
    await s.close();
    const expected = (3 * (1000 * 0.02 + 2000 * 0.15)) / 1e6;
    assert.ok(Math.abs(JSON.parse(readFileSync(path.join(dir, "budget.json"), "utf8")).spendUsd - expected) < 1e-9);

    removeDir(dir);
    mkdirSync(dir);
    reset(() => ({ usage: null }));
    s = await startApp({ fake, stateDir: dir });
    await postRun(s.url, ROUTES.debate, {
      question: "q",
      turnLimit: 1,
      roles: { advocate: "qwen/qwen4-35b-a3b", challenger: "qwen/qwen4-35b-a3b", arbiter: "qwen/qwen4-35b-a3b" },
    });
    await s.close();
    const spend = JSON.parse(readFileSync(path.join(dir, "budget.json"), "utf8")).spendUsd;
    assert.ok(spend >= (3 * 4096 * 0.15) / 1e6, "unknown usage charged at worst case");
  } finally {
    removeDir(dir);
  }
});

test("budget running out mid-run fails that call cleanly, without calling upstream", async () => {
  reset(() => ({ content: "", usage: null })); // always empty: the retry needs more budget
  const budget = new DailyBudget({ maxRuns: 10, maxSpendUsd: 0.003 });
  const cfg = loadConfig({ env: { DEEPR_BASE_URL: fake.url } });
  const ticket = budget.startRun(0);
  const call = makeCaller({ cfg, apiKey: TEST_KEY, fetchImpl: fetch, budget, ticket, signal: new AbortController().signal, log: () => {}, stats: { calls: 0 } });
  const r = await call("mistralai/mistral-small-2603", "sys", "user");
  // First attempt fits (worst case ~0.0025), the empty-reply retry does not.
  assert.deepEqual(r, { ok: false, kind: "budget", message: "was skipped because today's demo budget is used up" });
  assert.equal(fake.requests.length, 1);
  budget.finishRun(ticket);
  assert.ok(budget.snapshot().spendUsd <= 0.003);
});

test("concurrency cap: extra runs get a busy 503 while others are in flight", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  reset(async () => {
    await gate;
    return {};
  });
  const s = await startApp({ fake, config: { maxConcurrentRuns: 1 } });
  try {
    const first = postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 });
    for (let i = 0; i < 100 && s.app.inFlight < 1; i++) await new Promise((r) => setTimeout(r, 10));
    const second = await postRun(s.url, ROUTES.council, { question: "q" });
    assert.equal(second.status, 503);
    assert.equal(second.json.error, "busy");
    release();
    assert.equal((await first).events.at(-1).type, "complete");
    assert.equal((await postRun(s.url, ROUTES.debate, { question: "q", turnLimit: 1 })).status, 200);
  } finally {
    release();
    await s.close();
  }
});

test("missing key: server starts, healthz configured:false, runs refused, nothing called", async () => {
  reset();
  const s = await startApp({ fake, apiKey: "" });
  try {
    const h = await (await fetch(`${s.url}/healthz`)).json();
    assert.deepEqual(h, { ok: true, configured: false, version: "dev" });
    const c = await (await fetch(`${s.url}/api/config`)).json();
    assert.equal(c.configured, false);
    for (const route of Object.values(ROUTES)) {
      const r = await postRun(s.url, route, { question: "q" });
      assert.equal(r.status, 503);
      assert.equal(r.json.error, "unconfigured");
    }
    assert.equal(fake.requests.length, 0);
  } finally {
    await s.close();
  }
});

test("healthz and config with a key", async () => {
  const s = await startApp({ fake });
  try {
    const r = await fetch(`${s.url}/healthz`);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), '{"ok":true,"configured":true,"version":"dev"}');
    const c = await (await fetch(`${s.url}/api/config`)).json();
    assert.equal(c.models.length, 7);
    assert.ok(c.models.every((m) => m.id && m.name && !("priceIn" in m) && !("reasoning" in m)));
    assert.equal(c.limits.maxPromptChars, 2000);
    assert.equal(JSON.stringify(c).includes(TEST_KEY), false);
    assert.equal((await fetch(`${s.url}/api/council`, { method: "POST" })).status, 404, "legacy non-stream route removed");
    assert.equal((await fetch(`${s.url}/api/health`)).status, 404);
  } finally {
    await s.close();
  }
});

test("logs never contain prompt text, reply text or the key", async () => {
  const marker = "ZEBRA-PROMPT-7731";
  const reply = "OKAPI-REPLY-4410";
  reset((body) => (body.model === "deepseek/deepseek-v4.1-flash" ? { status: 500 } : { content: `${reply} ok` }));
  const s = await startApp({ fake });
  try {
    for (const route of Object.values(ROUTES)) {
      await postRun(s.url, route, { question: `Tell me about ${marker}` });
    }
    await postRun(s.url, ROUTES.council, { question: `${marker}`.repeat(300) });
    const all = s.logs.join("\n");
    assert.ok(s.logs.length > 10);
    assert.equal(all.includes(marker), false);
    assert.equal(all.includes(reply), false);
    assert.equal(all.includes(TEST_KEY), false);
    assert.equal(all.includes("SECRET-UPSTREAM-DETAIL"), false);
    assert.ok(fake.requests.some((q) => q.body.messages[1].content.includes(marker)), "the marker did reach the model");
  } finally {
    await s.close();
  }
});
