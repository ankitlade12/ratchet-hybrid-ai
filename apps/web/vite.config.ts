import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { APP_ID } from './src/platform/firebase-config.ts';
import { devAppCheckDebugToken } from './vite/dev-appcheck-token.ts';

export default defineConfig({
  plugins: [
    // vite dev only: this machine's App Check debug token, read from configstore per request (D-11).
    devAppCheckDebugToken({ appId: APP_ID }),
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
});
