// DeepR: the built frontend (dist/) and the run API in one small server.
// Zero runtime dependencies; Node 20+. This module only builds the app; start.js is
// the entry point that listens.

import http from "node:http";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { APP_DIR, loadConfig, readVersion } from "./lib/config.js";
import { DailyBudget } from "./lib/budget.js";
import { RateLimiter, clientIp } from "./lib/ratelimit.js";
import { DEFAULTS, publicModelList } from "./lib/models.js";
import { MAX_COUNCIL_MEMBERS, MAX_DEBATE_CYCLES, MIN_COUNCIL_MEMBERS, validateRun } from "./lib/validate.js";
import { MODES, RunFailure } from "./lib/modes.js";
import { MAX_CALLS_PER_RUN, estimateRunUsd, makeCaller } from "./lib/runner.js";

export const STATE_FILE_NAME = "budget.json";

export function buildMessages(cfg) {
  const minutes = Number.isInteger(cfg.rateWindowMinutes) ? cfg.rateWindowMinutes : cfg.rateWindowMinutes.toFixed(1);
  return Object.freeze({
    bad_request: "The request was malformed. Reload the page and try again.",
    foreign_origin: "Cross-origin requests are not accepted.",
    too_large: "The request is too large.",
    empty: "Please enter a question.",
    too_long: `Questions are limited to ${cfg.maxPromptChars} characters.`,
    bad_model: "One of the selected models is not available. Reload the page and pick from the list.",
    bad_members: `Pick between ${MIN_COUNCIL_MEMBERS} and ${MAX_COUNCIL_MEMBERS} different council members.`,
    bad_turns: `The turn limit must be Smart or 1 to ${MAX_DEBATE_CYCLES}.`,
    unconfigured: "DeepR has no model API key configured right now, so runs are unavailable.",
    rate_window: `You have started ${cfg.ratePerWindow} runs in the last ${minutes} minutes. Please wait a few minutes and try again.`,
    rate_day: `You have reached today's limit of ${cfg.ratePerDay} runs. Please come back tomorrow (UTC).`,
    busy: "DeepR is busy with other runs. Please try again in a moment.",
    daily_runs: "DeepR has reached its daily run limit. Please come back tomorrow (UTC).",
    daily_budget: "DeepR has used today's model budget. Please come back tomorrow (UTC).",
    run_timeout: `The run took longer than ${Math.round(cfg.runTimeoutMs / 1000)} seconds and was stopped. Please try again.`,
    not_found: "Not found.",
    method: "Method not allowed.",
    internal: "Something went wrong on the server. Please try again.",
  });
}

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const RUN_ROUTES = {
  "/api/council/stream": "council",
  "/api/dxo/stream": "dxo",
  "/api/debate/stream": "debate",
};

function defaultLog(entry) {
  console.log(JSON.stringify(entry));
}

/** Every file under dist/, read once into memory. Missing dist = empty map. */
function loadStatics(distDir) {
  const files = new Map();
  const walk = (dir, prefix) => {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const full = path.join(dir, name);
      const route = `${prefix}/${name}`;
      const st = statSync(full);
      if (st.isDirectory()) walk(full, route);
      else if (st.isFile()) {
        const ext = path.extname(name).toLowerCase();
        files.set(route, {
          body: readFileSync(full),
          type: CONTENT_TYPES[ext] ?? "application/octet-stream",
          // Vite puts content-hashed names under assets/; everything else may change.
          cache: route.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
        });
      }
    }
  };
  walk(distDir, "");
  const index = files.get("/index.html");
  if (index) files.set("/", index);
  return files;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(Object.assign(new Error("body too large"), { code: "too_large" }));
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      if (err) reject(err);
      else resolve(value);
    };
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        req.resume();
        finish(Object.assign(new Error("body too large"), { code: "too_large" }));
      } else {
        chunks.push(chunk);
      }
    });
    req.on("end", () => finish(null, Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => finish(err));
    req.on("close", () => finish(Object.assign(new Error("aborted"), { code: "aborted" })));
  });
}

/**
 * Same-origin check for POSTs. A browser's cross-site request says so in
 * Sec-Fetch-Site; when Origin is sent, its host must equal Host (or be listed in
 * DEEPR_ALLOWED_ORIGINS). Requests without Origin (curl, tests) pass; they cannot
 * carry a victim's browser state anyway, and DeepR has no cookies.
 */
function sameOrigin(req, allowed) {
  const site = req.headers["sec-fetch-site"];
  if (site === "cross-site" || site === "same-site") return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false; // includes Origin: null
  }
  if (allowed.includes(url.origin.toLowerCase())) return true;
  const expected = req.headers.host;
  return Boolean(url.host) && typeof expected === "string" && url.host.toLowerCase() === expected.toLowerCase();
}

/**
 * Build the app. Options (all optional, mostly for tests):
 *   env       environment (DEEPR_*, STATE_DIRECTORY)
 *   config    overrides applied on top of env
 *   distDir   built frontend (default: <app>/dist)
 *   fetch     fetch implementation for upstream calls
 *   now       clock in ms
 *   log       structured logger (receives plain objects)
 *   stateDir  where budget.json is kept (default: first entry of STATE_DIRECTORY)
 */
export function createApp(options = {}) {
  const env = options.env ?? process.env;
  const config = loadConfig({ env, overrides: options.config });
  const apiKey = String(env.DEEPR_API_KEY ?? "").trim();
  const configured = apiKey.length > 0;
  const now = options.now ?? Date.now;
  const log = options.log ?? defaultLog;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const version = readVersion(options.appDir ?? APP_DIR);
  const messages = buildMessages(config);
  const statics = loadStatics(options.distDir ?? path.join(APP_DIR, "dist"));

  // systemd may list several directories, separated by ":" (path.delimiter on Linux).
  const stateDir =
    options.stateDir ?? (env.STATE_DIRECTORY ? env.STATE_DIRECTORY.split(path.delimiter)[0] : null);
  const budget = new DailyBudget({
    maxRuns: config.dailyRunCap,
    maxSpendUsd: config.dailyBudgetUsd,
    stateFile: stateDir ? path.join(stateDir, STATE_FILE_NAME) : null,
    now,
    onError: (err) => log({ event: "state_error", error: err.code || err.name }),
  });
  const limiter = new RateLimiter({
    perWindow: config.ratePerWindow,
    windowMs: config.rateWindowMinutes * 60_000,
    perDay: config.ratePerDay,
    maxKeys: config.rateMaxTrackedIps,
    now,
  });
  let inFlight = 0;

  // Log lines carry a salted hash prefix instead of an address.
  const salt = randomBytes(16);
  const who = (ip) => createHash("sha256").update(salt).update(ip).digest("hex").slice(0, 10);

  function send(res, status, headers, body) {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
  }

  function sendJson(res, status, value, headers = {}) {
    send(
      res,
      status,
      { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
      JSON.stringify(value),
    );
  }

  function fail(res, status, code, mode, headers = {}) {
    log({ event: "run_rejected", mode, status, error: code });
    sendJson(res, status, { error: code, message: messages[code] }, headers);
  }

  async function handleRun(req, res, mode) {
    if (req.method !== "POST") return fail(res, 405, "method", mode, { Allow: "POST" });
    if (!sameOrigin(req, config.allowedOrigins)) return fail(res, 403, "foreign_origin", mode);
    const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") return fail(res, 415, "bad_request", mode);

    let raw;
    try {
      raw = await readBody(req, config.maxBodyBytes);
    } catch (err) {
      if (err.code === "too_large") return fail(res, 413, "too_large", mode, { Connection: "close" });
      return; // client went away
    }
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return fail(res, 400, "bad_request", mode);
    }
    const checked = validateRun(mode, payload, config);
    if (!checked.ok) return fail(res, 400, checked.code, mode);
    const input = checked.input;

    if (!configured) return fail(res, 503, "unconfigured", mode);
    if (inFlight >= config.maxConcurrentRuns) return fail(res, 503, "busy", mode, { "Retry-After": "10" });

    const ip = clientIp(req);
    const limit = limiter.check(ip);
    if (!limit.ok) {
      log({ event: "rate_limited", who: who(ip), window: limit.reason });
      return limit.reason === "day"
        ? fail(res, 429, "rate_day", mode)
        : fail(res, 429, "rate_window", mode, { "Retry-After": String(limit.retryAfterSec) });
    }

    const ticket = budget.startRun(estimateRunUsd(mode, input, config));
    if (ticket.error) return fail(res, 503, ticket.error === "runs" ? "daily_runs" : "daily_budget", mode);

    inFlight += 1;
    const started = now();
    const controller = new AbortController();
    const stats = { calls: 0 };
    let clientGone = false;
    let timedOut = false;
    let outcome = "error";

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      Connection: "keep-alive",
    });
    req.socket.setNoDelay(true);
    res.write(": stream open\n\n");

    const emit = (event) => {
      if (clientGone || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      if (!clientGone && !res.writableEnded) res.write(": ping\n\n");
    }, config.heartbeatMs);
    const runTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, config.runTimeoutMs);
    res.on("close", () => {
      if (!res.writableFinished) {
        clientGone = true;
        controller.abort(); // stops in-flight upstream calls
      }
    });

    log({ event: "run_start", mode, who: who(ip), reserved_usd: Math.round(ticket.reservedUsd * 1e9) / 1e9 });
    const ctx = {
      cfg: config,
      emit,
      signal: controller.signal,
      call: makeCaller({ cfg: config, apiKey, fetchImpl, budget, ticket, signal: controller.signal, log, stats, now }),
    };

    try {
      const result = await MODES[mode](ctx, input);
      if (timedOut) {
        emit({ type: "error", code: "run_timeout", message: messages.run_timeout });
        outcome = "timeout";
      } else {
        emit({ type: "complete", mode, ...result });
        outcome = "complete";
      }
    } catch (err) {
      if (err instanceof RunFailure) {
        if (timedOut) {
          emit({ type: "error", code: "run_timeout", message: messages.run_timeout });
          outcome = "timeout";
        } else {
          emit({ type: "error", code: "run_failed", message: err.message });
          outcome = clientGone ? "client_gone" : "failed";
        }
      } else {
        log({ event: "error", error: err?.name || "Error" });
        emit({ type: "error", code: "internal", message: messages.internal });
      }
    } finally {
      clearTimeout(runTimer);
      clearInterval(heartbeat);
      budget.finishRun(ticket);
      inFlight -= 1;
      log({
        event: "run_end",
        mode,
        outcome: clientGone ? "client_gone" : outcome,
        calls: stats.calls,
        ms: now() - started,
        run_cost_usd: Math.round(ticket.chargedUsd * 1e9) / 1e9,
        day_spend_usd: budget.snapshot().spendUsd,
      });
      if (!res.writableEnded) res.end();
    }
  }

  function handleConfig(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "method", message: messages.method }, { Allow: "GET, HEAD" });
    sendJson(res, 200, {
      configured,
      version,
      models: publicModelList(),
      defaults: DEFAULTS,
      limits: {
        maxPromptChars: config.maxPromptChars,
        minCouncilMembers: MIN_COUNCIL_MEMBERS,
        maxCouncilMembers: MAX_COUNCIL_MEMBERS,
        maxDebateCycles: MAX_DEBATE_CYCLES,
        maxCallsPerRun: MAX_CALLS_PER_RUN,
      },
    });
  }

  async function handle(req, res) {
    const route = (req.url || "/").split("?")[0];
    const mode = RUN_ROUTES[route];
    if (mode) return handleRun(req, res, mode);
    if (route === "/api/config") return handleConfig(req, res);

    const isRead = req.method === "GET" || req.method === "HEAD";
    if (route === "/healthz") {
      if (!isRead) return sendJson(res, 405, { error: "method" }, { Allow: "GET, HEAD" });
      return sendJson(res, 200, { ok: true, configured, version });
    }
    if (route.startsWith("/api/")) return sendJson(res, 404, { error: "not_found", message: messages.not_found });

    const file = statics.get(route);
    if (!file) {
      if (route === "/") {
        return send(res, 503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, "Frontend not built: run npm run build\n");
      }
      return send(res, 404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, "Not found\n");
    }
    if (!isRead) {
      return send(res, 405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD" }, "Method not allowed\n");
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": file.type,
      "Content-Length": file.body.length,
      "Cache-Control": file.cache,
    });
    res.end(req.method === "HEAD" ? undefined : file.body);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      log({ event: "error", error: err?.name || "Error" });
      if (!res.headersSent) sendJson(res, 500, { error: "internal", message: messages.internal });
      else res.destroy();
    });
  });
  server.requestTimeout = 30_000; // receiving the request only; SSE responses may run longer
  server.headersTimeout = 15_000;

  return {
    server,
    config,
    configured,
    version,
    budget,
    limiter,
    get inFlight() {
      return inFlight;
    },
  };
}
