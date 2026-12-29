#!/usr/bin/env node
// Entry point: always starts the server. server.js only builds the app; starting
// lives here so it never depends on comparing paths (systemd runs this file through
// the /opt/deepr/current symlink, which Node resolves for import.meta.url).

import { createApp } from "./server.js";

const log = (entry) => console.log(JSON.stringify(entry));

function listenPort(raw) {
  if (raw === undefined || raw.trim() === "") return 9010;
  const text = raw.trim();
  const port = Number(text);
  if (!/^\d+$/.test(text) || port > 65535) throw new Error(`PORT must be an integer 0-65535, got "${raw}"`);
  return port; // 0 = any free port (tests)
}

const app = createApp();
app.server.listen(listenPort(process.env.PORT), "127.0.0.1", () => {
  log({
    event: "listening",
    port: app.server.address().port,
    configured: app.configured,
    version: app.version,
  });
  if (!app.configured) log({ event: "unconfigured", note: "DEEPR_API_KEY is empty; runs are unavailable" });
});

const stop = () => {
  app.server.close(() => process.exit(0));
  app.server.closeAllConnections?.();
  setTimeout(() => process.exit(0), 10_000).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
