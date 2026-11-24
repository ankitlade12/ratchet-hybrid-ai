import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

// The UI test harness: a test-mode build of apps/web, served by vite preview, driven in the
// installed Chrome. Each plan runs its specs on its own port and build folder
// (RATCHET_UI_PORT=41NN builds into apps/web/dist-test-41NN), so plans in one wave share neither.
const port = Number(process.env.RATCHET_UI_PORT ?? '4179');
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('RATCHET_UI_PORT must be a port number from 1024 to 65535');
}
const baseURL = `http://localhost:${port}`;

// npm resolves `-w apps/web` from the repo root, not from this folder.
export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

// The installed Chrome, headless, in Playwright's throwaway profile, recording nothing: no
// trace, video or screenshot can carry page content out of a run (T-03-01).
export const browserUse = {
  channel: 'chrome',
  headless: true,
  trace: 'off',
  video: 'off',
  screenshot: 'off',
} as const;

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  grepInvert: /@live|@deployed|@enforced/,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: `test-results/${port}`,
  use: { ...browserUse, baseURL },
  webServer: {
    command: 'npm run build:test -w apps/web && npm run preview:test -w apps/web',
    cwd: REPO_ROOT,
    env: { RATCHET_UI_PORT: String(port), RATCHET_UI_OUT: `dist-test-${port}` },
    url: baseURL,
    // A server already on this port belongs to something else: fail instead of testing it.
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
