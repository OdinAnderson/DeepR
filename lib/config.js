import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Directory holding server.js, lib/ and dist/ (the built frontend). */
export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * Every tunable, its DEEPR_* variable and its default. All are numbers; each must be
 * a plain non-negative decimal (integers where `int`), or the server refuses to start.
 */
const NUMERIC = {
  ratePerWindow: { env: "DEEPR_RATE_PER_WINDOW", def: 5, int: true },
  rateWindowMinutes: { env: "DEEPR_RATE_WINDOW_MINUTES", def: 10, int: false, min: 0.001 },
  ratePerDay: { env: "DEEPR_RATE_PER_DAY", def: 20, int: true },
  rateMaxTrackedIps: { env: "DEEPR_RATE_MAX_TRACKED_IPS", def: 5000, int: true, min: 1 },
  dailyRunCap: { env: "DEEPR_DAILY_RUN_CAP", def: 60, int: true },
  dailyBudgetUsd: { env: "DEEPR_DAILY_BUDGET_USD", def: 0.25, int: false },
  maxConcurrentRuns: { env: "DEEPR_MAX_CONCURRENT_RUNS", def: 2, int: true },
  maxPromptChars: { env: "DEEPR_MAX_PROMPT_CHARS", def: 2000, int: true, min: 1 },
  maxBodyBytes: { env: "DEEPR_MAX_BODY_BYTES", def: 8192, int: true, min: 256 },
  maxTokens: { env: "DEEPR_MAX_TOKENS", def: 4096, int: true, min: 1 },
  callTimeoutMs: { env: "DEEPR_CALL_TIMEOUT_MS", def: 90_000, int: true, min: 1 },
  runTimeoutMs: { env: "DEEPR_RUN_TIMEOUT_MS", def: 300_000, int: true, min: 1 },
  heartbeatMs: { env: "DEEPR_HEARTBEAT_MS", def: 15_000, int: true, min: 10 },
  maxStageInputChars: { env: "DEEPR_MAX_STAGE_INPUT_CHARS", def: 6000, int: true, min: 100 },
  maxOutputChars: { env: "DEEPR_MAX_OUTPUT_CHARS", def: 20_000, int: true, min: 100 },
};

function numberFromEnv(name, raw, spec) {
  const text = raw.trim();
  const ok = spec.int ? /^\d+$/.test(text) : /^\d+(\.\d+)?$/.test(text);
  const value = Number(text);
  if (!ok || !Number.isFinite(value) || value < (spec.min ?? 0)) {
    throw new Error(`config: ${name} must be a ${spec.int ? "whole" : "decimal"} number >= ${spec.min ?? 0}`);
  }
  return value;
}

function parseOrigins(raw) {
  const list = [];
  for (const part of String(raw || "").split(",")) {
    const text = part.trim();
    if (!text) continue;
    let url;
    try {
      url = new URL(text);
    } catch {
      throw new Error(`config: DEEPR_ALLOWED_ORIGINS entry "${text}" is not a URL`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("config: DEEPR_ALLOWED_ORIGINS entries must be http(s) origins");
    }
    list.push(url.origin.toLowerCase());
  }
  return list;
}

/**
 * Defaults, overridden by DEEPR_* environment variables, overridden by `overrides`
 * (tests). The API key is deliberately not part of the config object, so the config
 * can be logged or inspected safely.
 */
export function loadConfig({ env = process.env, overrides = {} } = {}) {
  const cfg = {};
  for (const [key, spec] of Object.entries(NUMERIC)) {
    const raw = env[spec.env];
    cfg[key] = raw !== undefined && raw.trim() !== "" ? numberFromEnv(spec.env, raw, spec) : spec.def;
  }
  cfg.baseUrl = env.DEEPR_BASE_URL && env.DEEPR_BASE_URL.trim() ? env.DEEPR_BASE_URL.trim() : DEFAULT_BASE_URL;
  cfg.allowedOrigins = parseOrigins(env.DEEPR_ALLOWED_ORIGINS);
  Object.assign(cfg, overrides);

  cfg.baseUrl = String(cfg.baseUrl || "").replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s]+$/.test(cfg.baseUrl)) throw new Error("config: DEEPR_BASE_URL must be an http(s) URL");
  for (const key of Object.keys(NUMERIC)) {
    if (!(typeof cfg[key] === "number" && Number.isFinite(cfg[key]) && cfg[key] >= 0)) {
      throw new Error(`config: ${key} must be a non-negative number`);
    }
  }
  return Object.freeze(cfg);
}

/** The deploy script writes VERSION (tag=, commit=, deployed=) into each release. */
export function readVersion(dir = APP_DIR) {
  try {
    const text = readFileSync(path.join(dir, "VERSION"), "utf8");
    const match = /^tag=(.+)$/m.exec(text);
    if (match) return match[1].trim();
  } catch {
    // No VERSION file: a local checkout.
  }
  return "dev";
}
