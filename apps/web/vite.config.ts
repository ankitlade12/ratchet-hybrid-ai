import { fileURLToPath } from 'node:url';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { APP_ID } from './src/platform/firebase-config.ts';
import { devAppCheckDebugToken } from './vite/dev-appcheck-token.ts';
import { devResultsWriter } from './vite/dev-results-writer.ts';
import { labPack } from './vite/lab-pack.ts';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const RECORDINGS = fileURLToPath(new URL('../../.recordings', import.meta.url));
// The replay pack scripts/lab-pack.ts builds (git-ignored): the lab's data (plan 05-01, D-03).
const LAB_PACK = fileURLToPath(new URL('./lab-pack', import.meta.url));
// The overnight record page runs under RATCHET_NIGHT=1 (plan 02-17): no file watcher and no HMR,
// so no file edit can reload the page mid-run.
const NIGHT = process.env.RATCHET_NIGHT === '1';

export default defineConfig({
  plugins: [
    // vite dev only: this machine's App Check debug token, read from configstore per request (D-11).
    devAppCheckDebugToken({ appId: APP_ID }),
    // vite dev only: /dev-api, where dev pages write probe results and recordings (D-40).
    devResultsWriter({ root: RECORDINGS, repoRoot: REPO_ROOT }),
    // Test builds and builds flagged RATCHET_PUBLISH_LAB_PACK=1 carry the verified pack in
    // <outDir>/lab-pack/; a plain production build carries none (D-03).
    labPack({ packDir: LAB_PACK }),
    preact(),
    VitePWA({
      // The page asks before activating an update, so the side panel never reloads mid-ticket.
      registerType: 'prompt',
      // main.tsx registers the worker through useRegisterSW.
      injectRegister: null,
      // The installed app opens the Workspace (UI-SPEC §23); scripts/gen-icons.ts draws every icon
      // from brand/mark.ts. The plugin precaches the manifest and its icons.
      manifest: {
        name: 'Ratchet',
        short_name: 'Ratchet',
        description: 'Triage and draft support replies in seconds.',
        start_url: '/app',
        scope: '/',
        display: 'standalone',
        background_color: '#EDF1EB',
        theme_color: '#1D5C47',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      // index.html's icons, precached beside the manifest's own.
      includeAssets: ['favicon.svg', 'favicon-32.png', 'apple-touch-icon.png'],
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
