# DeepR

A public beta demo of multi-model deliberation. You ask one question; several AI models work on it together in one of three modes, and the page shows each step as it happens.

Public URL: **https://beachmonkey.ai/deepr/**

| Mode | What happens | Model calls per run |
|------|--------------|---------------------|
| **Council** | 2-4 members answer independently (in parallel); a chairman compares them and gives the final recommendation, agreements, disagreements and a consensus score. | members + 1 (default 4) |
| **DxO** | Lead Researcher → Critical Reviewer → Domain Expert → Data Analyst → Final Decision, in order; each sees the earlier steps. | 5 |
| **Debate** | Advocate → Challenger → Arbiter, for 1-3 rounds, or "Smart" (the Arbiter stops when settled, max 3). | 3 per round (3-9) |

An empty reply is retried once, so a run can make at most one extra call per model call; every run is capped at 16 calls. History of the project (Replit, Azure): [HISTORY.md](HISTORY.md).

- `server.js`: one zero-dependency Node server (`node:http` + global `fetch`) that serves the built frontend (`dist/`) and the API. `start.js` is the entry point: it always starts the server and binds `127.0.0.1` only.
- `frontend/`: React 18 + Vite + Tailwind. Built with relative URLs (`base: './'`, API calls as `api/...`), so it works under `/deepr/`. No service worker.
- All model calls go to OpenRouter (`POST {base}/chat/completions`) with one key.

## Models

The server accepts only these seven ids, in every field of every mode; anything else is a `400` before anything is counted or spent.

| Id | Shown as | $/1M in | $/1M out | `reasoning` sent |
|----|----------|--------:|---------:|------------------|
| `openai/gpt-6-luna` | GPT-6 Luna | 0.10 | 0.50 | `{"effort":"low"}` |
| `anthropic/claude-haiku-5.5` | Claude Haiku 5.5 | 0.10 | 0.50 | `{"effort":"low"}` |
| `google/gemma-4-31b-it` | Gemma 4 31B | 0.08 | 0.133 | omitted (off by default) |
| `deepseek/deepseek-v4.1-flash` | DeepSeek V4.1 Flash | 0.05 | 0.24 | `{"effort":"low"}` |
| `qwen/qwen4-35b-a3b` | Qwen4 35B A3B | 0.02 | 0.15 | `{"effort":"low"}` |
| `mistralai/mistral-small-2603` | Mistral Small 4 | 0.15 | 0.60 | `{"effort":"none"}` |
| `z-ai/glm-5.3-flash` | GLM 5.3 Flash | 0.075 | 0.25 | `{"effort":"low"}` |

Every request is `{ model, messages: [system, user], max_tokens: 4096, reasoning?, usage: { include: true } }`. No `temperature`, no `response_format`; JSON replies (Council) are parsed tolerantly (code fences, surrounding prose, trailing commas) and fall back to the plain text. The list, prices and defaults live in [`lib/models.js`](lib/models.js).

Defaults (all changeable in the UI):

| Mode | Default models |
|------|----------------|
| Council | members GPT-6 Luna, DeepSeek V4.1 Flash, Mistral Small 4; chairman Claude Haiku 5.5 |
| DxO | Lead DeepSeek V4.1 Flash, Reviewer Claude Haiku 5.5, Expert Gemma 4 31B, Analyst Qwen4 35B A3B, Final GPT-6 Luna |
| Debate | Advocate Gemma 4 31B, Challenger Mistral Small 4, Arbiter GLM 5.3 Flash; turn limit Smart |

## Layout

| Path | What it is |
|------|------------|
| `start.js` | Entry point: builds the app and listens (`npm start`, the systemd unit) |
| `server.js` | Static files from `dist/`, the run API, `GET /healthz` |
| `lib/` | config, models, validation, OpenRouter call, modes and prompts, reply parsing, rate limiter, daily budget |
| `frontend/` | React source; `npm run build` writes `dist/` at the repo root |
| `test/` | `node:test` suite against a fake OpenRouter; no network |
| `scripts/prefix-proxy.mjs` | Dev only: a local stand-in for the Caddy snippet (strips `/deepr`) |
| `deploy/` | deploy script, systemd unit, Caddy snippet, env example |

## Running locally

Node 20 or newer.

```bash
npm --prefix frontend ci
npm run build                               # frontend -> dist/
npm start                                   # http://127.0.0.1:9010/
node --env-file=.env start.js               # with a key (copy deploy/deepr.env.example to .env)
```

Without `DEEPR_API_KEY` the page loads, shows "API: not configured", runs return a clear `503 unconfigured` message, and `/healthz` reports `"configured": false`. There is no mock mode.

To see it under the production prefix, run the app and the prefix proxy (it strips `/deepr`, keeps `Host`, streams without buffering, redirects `/deepr` to `/deepr/`, 404s everything else):

```bash
PORT=9010 npm start
node scripts/prefix-proxy.mjs 8080 9010     # http://127.0.0.1:8080/deepr/
```

No origin override is needed there: the proxy keeps the `Host` header, so the browser's `Origin` matches it.

UI development with hot reload: `npm run dev` (API server with `--watch`, port 9010) plus `npm run dev:frontend` (Vite on http://127.0.0.1:5173/, forwarding `api/` to 9010 with the browser's `Host` kept).

## Configuration

Environment variables (see [`deploy/deepr.env.example`](deploy/deepr.env.example)). Invalid numbers stop the server at startup, which a deploy's health check catches.

| Variable | Default | Meaning |
|----------|---------|---------|
| `DEEPR_API_KEY` | (empty) | OpenRouter key. Server-side only; empty = unconfigured. |
| `DEEPR_BASE_URL` | `https://openrouter.ai/api/v1` | API base (tests point it at a fake) |
| `DEEPR_RATE_PER_WINDOW` / `DEEPR_RATE_WINDOW_MINUTES` | `5` / `10` | Runs per client IP per sliding window |
| `DEEPR_RATE_PER_DAY` | `20` | Runs per client IP per UTC day |
| `DEEPR_DAILY_RUN_CAP` | `60` | Runs per UTC day, all clients |
| `DEEPR_DAILY_BUDGET_USD` | `0.25` | Estimated spend per UTC day, all clients |
| `DEEPR_MAX_CONCURRENT_RUNS` | `2` | Runs in flight at once |
| `DEEPR_MAX_PROMPT_CHARS` | `2000` | Question length |
| `DEEPR_MAX_BODY_BYTES` | `8192` | Request body |
| `DEEPR_MAX_TOKENS` | `4096` | `max_tokens` per call (reasoning included) |
| `DEEPR_CALL_TIMEOUT_MS` | `90000` | Per model call |
| `DEEPR_RUN_TIMEOUT_MS` | `300000` | Whole run |
| `DEEPR_HEARTBEAT_MS` | `15000` | SSE comment heartbeat |
| `DEEPR_MAX_STAGE_INPUT_CHARS` | `6000` | Earlier output fed into a later stage, in total |
| `DEEPR_MAX_OUTPUT_CHARS` | `20000` | One model reply as shown |
| `DEEPR_ALLOWED_ORIGINS` | (empty) | Extra origins allowed to POST, comma-separated |
| `PORT` | `9010` | Listen port on `127.0.0.1` (`0` = any free port) |
| `STATE_DIRECTORY` | (unset) | Where `budget.json` is kept (set by systemd). Unset = in memory only. |

## Limits and protection

- **Per client IP**: 5 runs per 10 minutes and 20 per UTC day (in memory). The client IP is the rightmost `X-Forwarded-For` entry, trusted only from a loopback peer (Caddy), as in Ruin.
- **Global, per UTC day**: 60 runs and **$0.25** estimated spend. The OpenRouter key is shared with another app under a $10/month total, so this is deliberately small.
- **Concurrency**: 2 runs at once; more get `503 busy`.
- **Sizes**: question ≤ 2000 characters (UI counter + server), JSON body ≤ 8 KB (Caddy 16 KB), 2-4 council members, ≤ 3 debate rounds, ≤ 16 calls per run, `max_tokens` 4096 per call; earlier answers are clipped before being fed to later stages.
- **Timeouts**: 90 s per call, 300 s per run. Closing the page aborts the run and its upstream calls.
- **Failures**: one model failing (error, timeout, empty reply after one retry) is shown on its card and the run continues when enough remains (Council needs 2 answers; DxO needs the Lead and the Final Decision; Debate stops early with the last verdict after round 1). Otherwise the stream ends with a readable error. Raw upstream errors and the key never reach the browser.
- **Same origin only**: no CORS headers; a POST whose `Origin` host differs from `Host` (or with `Sec-Fetch-Site: cross-site`/`same-site`) gets `403`; `Content-Type: application/json` is required. Strict CSP (`default-src 'none'`, scripts/styles/fetch from self only, no framing), `nosniff`, no referrer.
- **Model output** is rendered with react-markdown: no raw HTML, unsafe link schemes dropped, images not rendered.
- **Logs** are JSON lines with mode, model ids, status, token counts, costs and timings, plus a salted hash instead of an IP. Never prompt text, replies, the key, or upstream bodies.

### Budget accounting and the state file

Before a run starts, its worst case is reserved: every planned call at its model's input price for an upper bound on input bytes, plus 4096 output tokens. While the run goes, each call first commits its own worst case (a retry grows the reservation, within the cap, or is skipped), and afterwards its actual cost replaces it: OpenRouter's `usage.cost` when present, else `prompt_tokens`/`completion_tokens` × the list prices. Calls that time out, are aborted, fail, or return no usage stay charged at their worst case. When the run ends, the reservation is replaced by the sum.

Counters are persisted (atomically, after every change) to **`$STATE_DIRECTORY/budget.json`**, which on oaks is `/var/lib/deepr/budget.json` (really `/var/lib/private/deepr/budget.json`):

```json
{"date":"2026-12-28","runs":12,"spendUsd":0.014253}
```

`date` is the UTC day, `runs` the runs started that day, `spendUsd` the estimated spend in USD (including reservations of runs still in flight). A new UTC day starts at zero. To read it: `ssh oaks sudo cat /var/lib/private/deepr/budget.json`.

## API

Paths are relative to the page: `/api/...` locally, `/deepr/api/...` in production.

- `GET api/config`: `{ configured, version, models: [{id, name, provider, color}], defaults, limits }`
- `POST api/council/stream`: `{ "question": "...", "members": ["id", ...], "chairman": "id" }`
- `POST api/dxo/stream`: `{ "question": "...", "roles": { "lead", "reviewer", "expert", "analyst", "final" } }`
- `POST api/debate/stream`: `{ "question": "...", "roles": { "advocate", "challenger", "arbiter" }, "turnLimit": "smart" | 1 | 2 | 3 }`
- `GET /healthz`: `{ "ok": true, "configured": true, "version": "v2026.12.28-1" }` (`"dev"` outside a release)

Model fields are optional (defaults apply); unknown fields are rejected. A run that passes validation and the limits answers `200 text/event-stream` with `data: {json}` events and `: ping` heartbeats, ending with exactly one `{"type":"complete", ...}` or `{"type":"error","code","message"}`. Per mode: `start`, `progress`, then Council `member` / `member_error` / `chairman`; DxO `role` / `role_error`; Debate `cycle_start` / `role_start` / `role_complete` / `role_error` / `cycle_complete`. Final fields: Council `members`, `chairman`; DxO `results` (`leadResearcher` … `finalDecision`); Debate `final_output`, `summary`, `stop_reason`, `cycles`.

Errors before the stream are JSON `{ "error": "<code>", "message": "<readable text>" }`: `400` (`bad_request`, `empty`, `too_long`, `bad_model`, `bad_members`, `bad_turns`), `403 foreign_origin`, `405`, `413 too_large`, `415`, `429` (`rate_window` with `Retry-After`, `rate_day`), `503` (`unconfigured`, `busy`, `daily_runs`, `daily_budget`).

## Tests

```bash
npm test
```

`node --test`, no dependencies, no network: a fake OpenRouter on `127.0.0.1`. Covers the allowlist in every field of every mode, the request body and reasoning setting per model, per-IP window and daily limits, the global run cap, the spend cap and its persistence and rollover, `usage.cost` vs token pricing vs worst case, concurrency, prompt and body size, cross-origin rejection, security headers, SSE for all three modes with their final fields, heartbeats, partial failures, too few members, final-stage failure, empty-reply retry, per-call and whole-run timeouts, client disconnect aborting upstream calls, bounded stage input, log hygiene, missing key, `/healthz`, and the `/deepr/` prefix (fixture and real `dist/` through the stripping proxy, plus a static scan for root-absolute URLs and stale model ids). The real-`dist/` check is skipped when the frontend is not built.

## Hosting on oaks

`oaks` (Ubuntu, aarch64, Node at `/usr/local/bin/node`) runs DeepR as tagged, immutable releases under a hardened system unit, behind the existing Caddy site for beachmonkey.ai, next to Ruin.

| Path | What it is |
|------|------------|
| `/opt/deepr/releases/<tag>/` | `start.js server.js lib/ dist/ package.json` plus `VERSION` (`tag=`, `commit=`, `deployed=`); root-owned, world-readable |
| `/opt/deepr/current` | Symlink to the running release; switched atomically |
| `/opt/deepr/previous` | Path of the release that was current before the last switch |
| `/opt/deepr/VERSION` | Copy of the running release's `VERSION` |
| `/etc/deepr/deepr.env` | `DEEPR_API_KEY` (and optional overrides), `root:root 0600` |
| `/etc/systemd/system/deepr.service` | [`deploy/deepr.service`](deploy/deepr.service): `DynamicUser`, read-only filesystem, no capabilities, private ranges denied, `MemoryMax=256M`, `PORT=9010` |
| `/var/lib/deepr/budget.json` | Daily counters (`StateDirectory=deepr`) |

systemd reads `deepr.env` as root before dropping to the dynamic user, so the service receives the key but cannot read the file.

### Going live (one time, in this order)

The app is deployed and passes its loopback health check before Caddy routes anything to it, so the public never sees a 502.

1. Env file, on oaks (type the key into the editor; do not put it on a command line):

   ```bash
   sudo install -d -m 755 /etc/deepr
   sudo install -m 600 -o root -g root /dev/null /etc/deepr/deepr.env
   sudoedit /etc/deepr/deepr.env        # DEEPR_API_KEY=...   (optional DEEPR_* overrides: see deploy/deepr.env.example)
   ```

2. Unit (from the workstation):

   ```bash
   scp deploy/deepr.service oaks:/tmp/deepr.service
   ssh oaks 'sudo install -m 644 /tmp/deepr.service /etc/systemd/system/deepr.service && rm /tmp/deepr.service && sudo systemctl daemon-reload && sudo systemctl enable deepr'
   ```

3. First deploy (from the workstation; see [Deploy](#deploy)). It exits non-zero unless `http://127.0.0.1:9010/healthz` on oaks reports the new version with `configured: true`. Confirm on oaks if you like:

   ```bash
   ssh oaks curl -s http://127.0.0.1:9010/healthz
   ```

4. Caddy, on oaks, only after step 3 succeeded. The deploy script never touches Caddy. Back up, then paste [`deploy/caddy-deepr.caddy`](deploy/caddy-deepr.caddy) inside the `beachmonkey.ai {` block, above its catch-all `handle {`. Validate with `sudo`:

   ```bash
   sudo cp -a /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-$(date +%Y%m%d%H%M%S)
   sudoedit /etc/caddy/Caddyfile
   sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
   sudo systemctl reload caddy
   curl -s https://beachmonkey.ai/deepr/healthz
   ```

   If validation fails, restore the backup instead of reloading.

### Deploy

Tag a commit that is on `main`, push the tag, then run the script with `bash` (Git Bash on Windows, or Linux) on a machine with Node 20+ and npm:

```bash
git tag v2026.12.28-1 origin/main && git push origin v2026.12.28-1
bash deploy/deploy.sh v2026.12.28-1
```

The script fetches `origin`, refuses tags not shaped `vYYYY.MM.DD-N` or not on `origin/main`, exports the tag with `git archive` into a temporary directory, runs `npm ci` and the Vite build there, and packs only the runtime files (`start.js server.js lib dist package.json`; no `node_modules`, tests or scripts). On oaks (via `sudo -n`) it refuses to continue unless `/etc/deepr/deepr.env` is `root:root 0600` with a non-empty `DEEPR_API_KEY` (checked without printing the file), extracts to `/opt/deepr/releases/<tag>` (root-owned, world-readable for the dynamic user), writes `VERSION`, records `previous`, switches `current`, restarts `deepr`, and polls `http://127.0.0.1:9010/healthz` until it reports the new version and `configured: true`. On failure it switches back and exits non-zero. On success it keeps current + 3 previous releases. Re-running the same tag is safe. `DEEPR_HOST` and `DEEPR_SSH` override the connection. `bash deploy/deploy.sh --build-only /tmp/deepr.tar` builds HEAD's tarball locally without touching oaks.

Check what is running:

```bash
ssh oaks cat /opt/deepr/VERSION
curl -s https://beachmonkey.ai/deepr/healthz
```

### Rollback

```bash
bash deploy/deploy.sh --rollback                  # to the release recorded in previous
bash deploy/deploy.sh --rollback v2026.12.28-1    # to a named release still on disk
```

### Removal

```bash
ssh oaks
sudo cp -a /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-$(date +%Y%m%d%H%M%S)
sudoedit /etc/caddy/Caddyfile          # delete the DeepR snippet
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && sudo systemctl reload caddy
sudo systemctl disable --now deepr
sudo rm /etc/systemd/system/deepr.service && sudo systemctl daemon-reload
sudo rm -rf /opt/deepr /etc/deepr /var/lib/private/deepr /var/lib/deepr
```

## License

MIT
