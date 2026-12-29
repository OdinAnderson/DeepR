// Test helpers: a fake OpenRouter server, an app launcher, and an SSE client.
// Everything listens on 127.0.0.1 with port 0; nothing touches the network.

import http from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../server.js";

export const TEST_KEY = "sk-or-test-SECRET-KEY-123";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function closeServer(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(() => resolve()));
}

/** Content the default fake returns, depending on which stage is asking. */
export function defaultReply(body) {
  const system = body.messages[0]?.content ?? "";
  const model = body.model;
  if (system.includes("member of an AI council")) {
    return JSON.stringify({
      summary: `Summary from ${model}.`,
      reasoning: `- Point one from ${model}\n- Point two`,
      confidence: 80,
    });
  }
  if (system.includes("You chair an AI council")) {
    return "```json\n" +
      JSON.stringify({
        finalDecision: `## Decision\n\nChairman ${model} decides.`,
        consensusScore: 77,
        agreements: ["A1"],
        disagreements: ["D1"],
      }) +
      "\n```";
  }
  if (system.includes("You are the Arbiter")) {
    return `## Verdict\n\nArbiter ${model} weighs in.\n\n[CONVERGENCE: YES - settled enough]`;
  }
  return `## Reply\n\nAnswer from ${model}.`;
}

/**
 * Start a fake OpenRouter. `handler(body, ctx)` may return:
 *   { content }            200 with that message content (default: defaultReply)
 *   { status, json }       that status/body
 *   { hang: true }         never answer (until the client goes away)
 *   { delayMs, ... }       wait first
 *   { usage }              override the usage block
 * ctx.count(model) is how many calls that model has had so far (this one included).
 */
export async function startFake(handler = () => ({})) {
  const requests = [];
  const closed = []; // models whose request was aborted by the client
  let counts = new Map();
  let epoch = 0; // bumped by reset(), so stragglers from an earlier test are ignored
  let current = handler;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        res.writeHead(400).end();
        return;
      }
      const mine = epoch;
      let finished = false;
      res.on("close", () => {
        if (!finished && mine === epoch) closed.push(body.model);
      });
      requests.push({ url: req.url, auth: req.headers.authorization, body });
      counts.set(body.model, (counts.get(body.model) ?? 0) + 1);
      const ctx = { count: (m) => counts.get(m) ?? 0 };
      const spec = (await current(body, ctx)) ?? {};
      if (spec.delayMs) await new Promise((r) => setTimeout(r, spec.delayMs));
      if (spec.hang) return; // keep the socket open
      if (res.destroyed) return;
      finished = true;
      if (spec.status && spec.status !== 200) {
        res.writeHead(spec.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(spec.json ?? { error: { message: "upstream said no: SECRET-UPSTREAM-DETAIL" } }));
        return;
      }
      const content = spec.content !== undefined ? spec.content : defaultReply(body);
      const usage = spec.usage !== undefined ? spec.usage : { prompt_tokens: 100, completion_tokens: 50, cost: 0.0001 };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "gen-1",
          model: body.model,
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
          ...(usage ? { usage } : {}),
        }),
      );
    });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/api/v1`,
    requests,
    closed,
    setHandler(h) {
      current = h;
    },
    /** Forget earlier requests, aborts and per-model counts; install a new handler. */
    reset(h = () => ({})) {
      epoch += 1;
      requests.length = 0;
      closed.length = 0;
      counts = new Map();
      current = h;
    },
    close: () => closeServer(server),
  };
}

/** A tiny stand-in for the built frontend, with relative asset URLs like Vite's. */
export function makeFixtureDist(dir) {
  mkdirSync(path.join(dir, "assets"), { recursive: true });
  writeFileSync(
    path.join(dir, "index.html"),
    '<!doctype html><html><head><link rel="icon" href="./icon-192x192.svg"><script type="module" crossorigin src="./assets/index-abc123.js"></script><link rel="stylesheet" href="./assets/index-abc123.css"></head><body><div id="root"></div></body></html>',
  );
  writeFileSync(path.join(dir, "assets", "index-abc123.js"), "fetch('api/config');\n");
  writeFileSync(path.join(dir, "assets", "index-abc123.css"), "body{}\n");
  writeFileSync(path.join(dir, "icon-192x192.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  return dir;
}

export function tempDir(prefix = "deepr-test-") {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/**
 * Start the app on a free port. `fake` (from startFake) supplies the base URL.
 * Returns { url, app, logs, close }. logs holds every structured log line as JSON text.
 */
export async function startApp({ fake, env = {}, config = {}, stateDir = null, distDir, apiKey = TEST_KEY, now } = {}) {
  const logs = [];
  const fixture = distDir ? null : makeFixtureDist(tempDir("deepr-dist-"));
  const app = createApp({
    env: {
      ...(apiKey ? { DEEPR_API_KEY: apiKey } : {}),
      ...(fake ? { DEEPR_BASE_URL: fake.url } : {}),
      ...env,
    },
    config: { heartbeatMs: 1000, ...config },
    stateDir,
    distDir: distDir ?? fixture,
    log: (entry) => logs.push(JSON.stringify(entry)),
    ...(now ? { now } : {}),
  });
  const port = await listen(app.server);
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    app,
    logs,
    async close() {
      await closeServer(app.server);
      if (fixture) removeDir(fixture);
    },
  };
}

/** Parse an SSE body into { events (data objects), comments }. */
export function parseSse(text) {
  const events = [];
  const comments = [];
  for (const block of text.split(/\n\n/)) {
    const data = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) comments.push(line.slice(1).trim());
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length) events.push(JSON.parse(data.join("\n")));
  }
  return { events, comments };
}

/** POST a run and read the whole response. */
export async function postRun(baseUrl, route, body, { headers = {}, signal } = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  const out = { status: res.status, headers: res.headers, text };
  if (res.headers.get("content-type")?.startsWith("text/event-stream")) Object.assign(out, parseSse(text));
  else {
    try {
      out.json = JSON.parse(text);
    } catch {
      out.json = null;
    }
  }
  return out;
}

export const ROUTES = {
  council: "/api/council/stream",
  dxo: "/api/dxo/stream",
  debate: "/api/debate/stream",
};
