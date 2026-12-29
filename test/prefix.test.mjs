// The app lives under /deepr/ behind a prefix-stripping proxy (Caddy handle_path in
// production, scripts/prefix-proxy.mjs here). Everything the page loads and calls
// must resolve under /deepr/.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPrefixProxy } from "../scripts/prefix-proxy.mjs";
import { ROUTES, parseSse, startApp, startFake } from "./helpers/fake.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_DIST = path.join(ROOT, "dist");

let fake;
before(async () => {
  fake = await startFake();
});
after(async () => {
  await fake.close();
});

async function withProxy(distDir, fn) {
  const s = await startApp({ fake, distDir });
  const proxy = createPrefixProxy({ appPort: s.port });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${proxy.address().port}`;
  try {
    await fn(base, s);
  } finally {
    proxy.closeAllConnections?.();
    await new Promise((r) => proxy.close(r));
    await s.close();
  }
}

/** src/href values in an HTML document. */
function htmlUrls(html) {
  return [...html.matchAll(/\s(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
}

async function checkPage(base, s) {
  const redirect = await fetch(`${base}/deepr`, { redirect: "manual" });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), "/deepr/");
  assert.equal((await fetch(`${base}/`)).status, 404, "proxy serves nothing outside /deepr/");
  assert.equal((await fetch(`${base}/api/config`)).status, 404);

  const page = await fetch(`${base}/deepr/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  const urls = htmlUrls(html);
  assert.ok(urls.length >= 2);
  for (const u of urls) {
    assert.ok(!u.startsWith("/") && !/^[a-z]+:/i.test(u), `relative asset URL expected, got ${u}`);
    const resolved = new URL(u, `${base}/deepr/`);
    assert.ok(resolved.pathname.startsWith("/deepr/"), resolved.pathname);
    const r = await fetch(resolved);
    assert.equal(r.status, 200, `${resolved.pathname} loads`);
    await r.arrayBuffer();
  }

  // API calls the page makes are relative ("api/...") and resolve under /deepr/.
  const cfgUrl = new URL("api/config", `${base}/deepr/`);
  assert.equal(cfgUrl.pathname, "/deepr/api/config");
  const cfg = await fetch(cfgUrl);
  assert.equal(cfg.status, 200);
  assert.equal((await cfg.json()).models.length, 7);
  assert.equal((await fetch(new URL("healthz", `${base}/deepr/`))).status, 200);

  // A run through the proxy, as the browser would send it: Origin = the proxy's origin.
  const res = await fetch(new URL(ROUTES.debate.slice(1), `${base}/deepr/`), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ question: "q", turnLimit: 1 }),
  });
  assert.equal(res.status, 200);
  const { events } = parseSse(await res.text());
  assert.equal(events.at(-1).type, "complete");
  assert.equal(s.app.inFlight, 0);
}

test("fixture build: assets, icons and API resolve under /deepr/ through the stripping proxy", async () => {
  await withProxy(undefined, checkPage);
});

test("real build (dist/), when present, resolves under /deepr/ too", { skip: !existsSync(path.join(REAL_DIST, "index.html")) && "dist/ not built (npm run build)" }, async () => {
  await withProxy(REAL_DIST, async (base, s) => {
    await checkPage(base, s);
    const html = await (await fetch(`${base}/deepr/`)).text();
    assert.equal(/manifest|registerSW|serviceWorker/i.test(html), false, "no PWA/service worker");
    const icon = htmlUrls(html).find((u) => u.endsWith(".svg"));
    assert.ok(icon, "favicon link present");
  });
});

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

test("static check: frontend source has no root-absolute fetch or asset URLs", () => {
  const files = [path.join(ROOT, "frontend", "index.html"), ...walk(path.join(ROOT, "frontend", "src"))].filter((f) =>
    /\.(jsx?|html|css)$/.test(f),
  );
  assert.ok(files.length > 10);
  const patterns = [
    /fetch\(\s*[`'"]\//, // fetch('/...')
    /\s(?:src|href)=["']\/(?!\/)/, // src="/..." href="/..."
    /[`'"]\/api\//, // '/api/...'
    /url\(\s*["']?\/(?!\/)/, // css url(/...)
    /new EventSource\(\s*[`'"]\//,
  ];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const p of patterns) assert.equal(p.test(text), false, `${path.relative(ROOT, f)} matches ${p}`);
  }
  const vite = readFileSync(path.join(ROOT, "frontend", "vite.config.js"), "utf8");
  assert.match(vite, /base:\s*'\.\/'/);
  assert.equal(/vite-plugin-pwa|VitePWA/.test(vite), false);
});

test("static check: no stale model ids or old provider paths in shipped source", () => {
  const files = [path.join(ROOT, "server.js"), path.join(ROOT, "start.js"), ...walk(path.join(ROOT, "lib")), ...walk(path.join(ROOT, "frontend", "src"))];
  const stale = /gpt-5|gpt-4|claude-(opus|sonnet)-4|claude-haiku-4|gemini-|llama|qwen3|glm-5\.2|deepseek-v4-flash|deepseek\/deepseek-v4"|AI_INTEGRATIONS|replit|USE_MOCK|mockData/i;
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    assert.equal(stale.test(text), false, `${path.relative(ROOT, f)}: ${stale.exec(text)?.[0]}`);
  }
});
