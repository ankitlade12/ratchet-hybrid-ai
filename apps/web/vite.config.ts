import { fileURLToPath } from 'node:url';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { APP_ID } from './src/platform/firebase-config.ts';
import { devAppCheckDebugToken } from './vite/dev-appcheck-token.ts';
import { devResultsWriter } from './vite/dev-results-writer.ts';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const RECORDINGS = fileURLToPath(new URL('../../.recordings', import.meta.url));
// The overnight record page runs under RATCHET_NIGHT=1 (plan 02-17): no file watcher and no HMR,
// so no file edit can reload the page mid-run.
const NIGHT = process.env.RATCHET_NIGHT === '1';

export default defineConfig({
  plugins: [
    // vite dev only: this machine's App Check debug token, read from configstore per request (D-11).
    devAppCheckDebugToken({ appId: APP_ID }),
    // vite dev only: /dev-api, where dev pages write probe results and recordings (D-40).
    devResultsWriter({ root: RECORDINGS, repoRoot: REPO_ROOT }),
    preact(),
    VitePWA({
      // The page asks before activating an update, so the side panel never reloads mid-ticket.
      registerType: 'prompt',
      // main.tsx registers the worker through useRegisterSW.
      injectRegister: null,
      manifest: false,
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        // Firebase Hosting serves its reserved /__/ URLs (the auth handler among them) before any
        // rewrite; the service worker must never answer those navigations with the app shell.
        navigateFallbackDenylist: [/^\/__\//],
      },
    }),
  ],
  // Writes under .recordings and .work must never reload a dev page mid-run (research Pitfall 10).
  server: NIGHT
    ? { hmr: false, watch: null }
    : { watch: { ignored: ['**/.recordings/**', '**/.work/**'] } },
});
