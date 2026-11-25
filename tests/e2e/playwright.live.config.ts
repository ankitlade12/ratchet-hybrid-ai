import { defineConfig } from '@playwright/test';
import { browserUse, REPO_ROOT } from './playwright.config.ts';

// Live UI runs, never part of verify. `dev` (the default) drives vite dev on port 5174 and runs
// the specs tagged @live: vite dev serves /local-secrets.js, which hands the page this machine's
// App Check debug token, so real cloud calls go through (they cost cents) while the harness never
// reads the token. `deployed` drives the hosted site and runs the specs tagged @deployed or
// @enforced (the latter skip themselves unless RATCHET_ENFORCED=1). A command-line --grep is applied
// on top of this one, so `--grep @enforced` needs @enforced here. Port 5173 belongs to another
// project and is never used.
const target = process.env.RATCHET_UI_TARGET ?? 'dev';
if (target !== 'dev' && target !== 'deployed') {
  throw new Error('RATCHET_UI_TARGET must be dev or deployed');
}
const DEV_URL = 'http://localhost:5174';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: `test-results/${target}`,
  ...(target === 'deployed'
    ? {
        grep: /@deployed|@enforced/,
        use: { ...browserUse, baseURL: 'https://ratchet-hybrid-ai.web.app' },
      }
    : {
        grep: /@live/,
        use: { ...browserUse, baseURL: DEV_URL },
        webServer: {
          command: 'npm run dev -w apps/web -- --port 5174 --strictPort',
          cwd: REPO_ROOT,
          url: DEV_URL,
          reuseExistingServer: false,
          timeout: 120_000,
        },
      }),
});
