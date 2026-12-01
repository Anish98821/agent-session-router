import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** The webui is a plain SPA that talks to the router's own REST API. It builds
 * to `public/`, which `server.ts` already serves via `express.static` — so the
 * server needs no knowledge of this build at all, and there is no second
 * process at runtime.
 *
 * In dev, Vite serves the SPA on its own port and proxies the API routes
 * through to the Express server, so `fetch('/sessions')` is same-origin in
 * both dev and prod and no base-URL config is needed anywhere in the client. */
const API_TARGET = `http://127.0.0.1:${process.env.ROUTER_PORT ?? 4500}`;

// Auth routes belong here too: without them, running `dev:webui` against a
// router started with a token leaves `/auth/status` and the `/login` redirect
// hitting Vite's own dev server instead of Express — so the Sign-out control
// never appears and a 401 redirect lands on a 404. Dev-only, but invisible
// until someone develops with auth on.
const apiRoutes = ['/sessions', '/webhooks', '/fs', '/health', '/internal', '/clusters', '/auth', '/login', '/logout'];

const webuiSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'webui/src');

// Baked in at build time so the sidebar can say which release is running —
// the first thing anyone asks when a bug report comes in.
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };

export default defineConfig({
  root: 'webui',
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [react(), tailwindcss()],
  // Must stay in sync with `paths` in webui/tsconfig.json — Vite resolves the
  // alias at build time, TypeScript only for typechecking, and they fail in
  // different ways if they drift.
  resolve: {
    alias: { '@': webuiSrc },
  },
  build: {
    // Relative to `root`, i.e. the repo's public/.
    outDir: '../public',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    proxy: Object.fromEntries(
      apiRoutes.map((route) => [route, { target: API_TARGET, changeOrigin: false }]),
    ),
  },
});
