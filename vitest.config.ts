import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    projects: [
      {
        test: {
          name: 'bridge',
          include: ['packages/bridge/test/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'router',
          include: ['packages/router/test/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'web',
          include: ['apps/web/src/**/*.test.ts'],
          setupFiles: ['apps/web/src/test-setup.ts'],
        },
      },
      {
        test: {
          name: 'extension',
          include: ['apps/extension/src/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'repo',
          include: ['tests/repo/**/*.test.ts'],
        },
      },
      // The Firestore rules suite (D-40): only under the emulator, through npm run test:rules
      // (firebase emulators:exec), so npm run test never lists it. One file at a time: the files
      // share the emulator's one database and clear it between cases. fake-indexeddb is installed
      // for the tests that run the recorder and flusher against the real rules.
      {
        test: {
          name: 'rules',
          include: ['tests/rules/**/*.test.ts'],
          setupFiles: ['apps/web/src/test-setup.ts'],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
