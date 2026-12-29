import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The app is served under a sub-path in production (https://beachmonkey.ai/deepr/),
// so every URL in the build is relative: base './' for assets, and the code calls the
// API as 'api/...' (relative to the page). No service worker.
//
// `npm run dev` here serves the UI on http://localhost:5173/ and forwards api/ to the
// Node server (npm run dev at the repo root, port 9010). changeOrigin stays false so
// the server's same-origin check sees matching Origin and Host.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.PORT || 9010}`,
        changeOrigin: false,
      },
    },
  },
});
