import { fileURLToPath } from 'node:url';
import { defineConfig } from '@lined/core';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The renderer lives in the repo (engine/), not in node_modules; these aliases
// are its only resolver.
const ENGINE = fileURLToPath(new URL('./engine', import.meta.url));

// In dev, the `lined` dev server hosts the client (port 5173) and proxies the API
// and the game WebSocket to the standalone game server (port 8787) so the
// browser talks to a single origin — exactly like production, where the game
// server serves the built client AND the socket from one port.
const SERVER_PORT = process.env.SERVER_PORT || process.env.PORT || '8787';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@lined\/engine$/, replacement: `${ENGINE}/build/engine.module.js` },
      { find: /^@lined\/engine\/addons\//, replacement: `${ENGINE}/addons/` },
    ],
  },
  server: {
    port: 5173,
    // Extra hostnames the dev server answers on (comma-separated). Kept out of
    // git because they are per-environment preview hosts.
    allowedHosts: process.env.LINED_ALLOWED_HOSTS?.split(','),
    // Agent worktrees live under .claude/worktrees; don't let their edits reload the dev tab.
    watch: { ignored: ['**/.claude/**', '**/dist/**'] },
    proxy: {
      '/api': { target: `http://localhost:${SERVER_PORT}`, changeOrigin: true },
      // Server-rendered pages (SEO content + public /u/<name> profiles) live on
      // the Node server, not the SPA.
      '/u/': { target: `http://localhost:${SERVER_PORT}`, changeOrigin: true },
      '/ws': { target: `ws://localhost:${SERVER_PORT}`, ws: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
  },
});
