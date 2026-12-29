# History

DeepR began in January 2026 as a Replit project: a React + Vite frontend with an Express backend that called OpenAI, Anthropic, Google Gemini and OpenRouter through Replit's "AI Integrations" (`AI_INTEGRATIONS_*` variables, billed to Replit credits), with a mock-data mode for demos and a `vite-plugin-pwa` service worker. The frontend was also wired to an Azure Static Web Apps GitHub workflow. Model lists were later refreshed in place (PR #7).

In December 2026 it was rebuilt to run on the `oaks` server behind Caddy at https://beachmonkey.ai/deepr/, following the same hosting pattern as Ruin: one zero-dependency Node server, a single OpenRouter key with a fixed seven-model allowlist, per-IP and global daily limits, SSE for all three modes, and tagged releases deployed by `deploy/deploy.sh`. The Replit files, the Express backend and its provider SDKs, the mock mode, the PWA and the Azure workflow were removed.
