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
    ],
  },
});
