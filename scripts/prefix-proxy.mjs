#!/usr/bin/env node
// Local stand-in for the Caddy snippet (dev only; never shipped):
//
//   node scripts/prefix-proxy.mjs [listenPort=8080] [appPort=9010]
//
// Listens on 127.0.0.1:<listenPort>, redirects /deepr to /deepr/ (308), strips the
// /deepr prefix and forwards to 127.0.0.1:<appPort> with streaming in both
// directions (no buffering, so SSE arrives as it is written), and 404s everything
// else. Like Caddy it keeps the Host header and appends X-Forwarded-For, so the app's
// same-origin check passes at http://127.0.0.1:<listenPort>/deepr/ with no override.

import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PREFIX = "/deepr";

export function createPrefixProxy({ appPort, appHost = "127.0.0.1", prefix = PREFIX }) {
  return http.createServer((req, res) => {
    const [pathname, query = null] = (req.url || "/").split(/\?(.*)/s, 2);
    if (pathname === prefix) {
      res.writeHead(308, { Location: `${prefix}/${query !== null ? `?${query}` : ""}` });
      res.end();
      return;
    }
    if (!pathname.startsWith(`${prefix}/`)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found (proxy)\n");
      return;
    }
    const stripped = pathname.slice(prefix.length) + (query !== null ? `?${query}` : "");
    const peer = req.socket.remoteAddress || "";
    const xff = req.headers["x-forwarded-for"] ? `${req.headers["x-forwarded-for"]}, ${peer}` : peer;
    const upstream = http.request(
      {
        host: appHost,
        port: appPort,
        method: req.method,
        path: stripped,
        headers: { ...req.headers, "x-forwarded-for": xff },
      },
      (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        res.flushHeaders();
        up.on("data", (chunk) => res.write(chunk));
        up.on("end", () => res.end());
        up.on("error", () => res.destroy());
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Bad gateway (proxy)\n");
      } else {
        res.destroy();
      }
    });
    // Client went away: drop the upstream connection too (the app aborts its run).
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const listenPort = Number(process.argv[2] || 8080);
  const appPort = Number(process.argv[3] || process.env.PORT || 9010);
  createPrefixProxy({ appPort }).listen(listenPort, "127.0.0.1", () => {
    console.log(`prefix proxy: http://127.0.0.1:${listenPort}${PREFIX}/ -> http://127.0.0.1:${appPort}/`);
  });
}
