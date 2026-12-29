import net from "node:net";
import { utcDay } from "./budget.js";

/**
 * Per-key run limits: a sliding window (default 5 runs per 10 minutes) and a per-UTC-day
 * count. Memory is bounded by maxKeys: when full, entries from earlier days go first,
 * then the least recently seen. Kept in memory only (a restart forgets it).
 */
export class RateLimiter {
  constructor({ perWindow, windowMs, perDay, maxKeys = 5000, now = Date.now }) {
    this.perWindow = perWindow;
    this.windowMs = windowMs;
    this.perDay = perDay;
    this.maxKeys = Math.max(1, maxKeys);
    this.now = now;
    this.entries = new Map();
  }

  get size() {
    return this.entries.size;
  }

  check(key) {
    const t = this.now();
    const day = utcDay(t);
    let entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key); // re-inserted below: Map order doubles as LRU order
    } else {
      if (this.entries.size >= this.maxKeys) this.#evict(day);
      entry = { recent: [], day, dayCount: 0 };
    }
    if (entry.day !== day) {
      entry.day = day;
      entry.dayCount = 0;
    }
    entry.recent = entry.recent.filter((ts) => t - ts < this.windowMs);
    this.entries.set(key, entry);

    if (entry.dayCount >= this.perDay) return { ok: false, reason: "day" };
    if (entry.recent.length >= this.perWindow) {
      const retryAfterSec = Math.max(1, Math.ceil((this.windowMs - (t - entry.recent[0])) / 1000));
      return { ok: false, reason: "window", retryAfterSec };
    }
    entry.recent.push(t);
    entry.dayCount += 1;
    return { ok: true };
  }

  #evict(today) {
    for (const [key, entry] of this.entries) {
      if (entry.day !== today) this.entries.delete(key);
    }
    while (this.entries.size >= this.maxKeys) {
      this.entries.delete(this.entries.keys().next().value);
    }
  }
}

function normalizeIp(value) {
  const ip = String(value || "").trim();
  return ip.toLowerCase().startsWith("::ffff:") && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
}

function isLoopback(ip) {
  return ip === "::1" || (net.isIPv4(ip) && ip.startsWith("127."));
}

/**
 * The client address. X-Forwarded-For is trusted only when the TCP peer is loopback
 * (Caddy on the same host), and then only its rightmost entry, which is the address
 * Caddy itself saw. Anything to the left could have been written by the client.
 */
export function clientIp(req) {
  const peer = normalizeIp(req.socket?.remoteAddress);
  if (isLoopback(peer)) {
    const header = req.headers["x-forwarded-for"];
    if (typeof header === "string" && header.trim()) {
      const rightmost = normalizeIp(header.split(",").pop());
      if (net.isIP(rightmost)) return rightmost;
    }
  }
  return peer || "unknown";
}
