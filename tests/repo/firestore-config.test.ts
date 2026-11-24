import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import vitestConfig from '../../vitest.config.ts';

// The Firestore deploy configuration and the rules suite's wiring (D-16, D-40, D-41): firebase.json
// deploys the committed rules and indexes only after the rules suite passes under the emulator, and
// `npm run test` runs every Vitest project except `rules`, which needs the emulator, so a new project
// can never be skipped by accident.
const root = new URL('../../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

type Project = { test?: { name?: string; include?: string[]; fileParallelism?: boolean } };
const projects = ((vitestConfig as { test?: { projects?: Project[] } }).test?.projects ?? []).map(
  (project) => project.test ?? {},
);

describe('firebase.json', () => {
  it('deploys the committed rules and indexes, after the Node check and the rules suite', () => {
    expect(readJson('firebase.json').firestore).toStrictEqual({
      rules: 'firestore.rules',
      indexes: 'firestore.indexes.json',
      predeploy: ['node scripts/check-node.mjs', 'npm run test:rules'],
    });
  });

  it('keeps the emulator on its port, with one project', () => {
    const { emulators } = readJson('firebase.json');
    expect(emulators.firestore).toEqual({ port: 8187 });
    expect(emulators.singleProjectMode).toBe(true);
  });

  it('declares no composite index: the invite list sorts on the client (D-09)', () => {
    expect(readJson('firestore.indexes.json')).toStrictEqual({ indexes: [], fieldOverrides: [] });
  });
});

describe('the test scripts', () => {
  const scripts = readJson('package.json').scripts as Record<string, string>;

  it('runs the rules suite only under the Firestore emulator, as demo-ratchet', () => {
    expect(scripts['test:rules']).toBe(
      'firebase emulators:exec --only firestore --project demo-ratchet "vitest run --project rules"',
    );
  });

  it('npm run test names every Vitest project except rules', () => {
    const named = [...(scripts.test ?? '').matchAll(/--project (\S+)/g)].map((m) => m[1]);
    expect(scripts.test?.startsWith('vitest run ')).toBe(true);
    expect(named).not.toContain('rules');
    expect([...named].sort()).toEqual(
      projects
        .map((project) => project.name)
        .filter((name) => name !== 'rules')
        .sort(),
    );
  });

  it('the rules project runs tests/rules one file at a time, with fake-indexeddb', () => {
    const rules = projects.find((project) => project.name === 'rules') as Project['test'] & {
      setupFiles?: string[];
    };
    expect(rules?.include).toEqual(['tests/rules/**/*.test.ts']);
    expect(rules?.fileParallelism).toBe(false);
    expect(rules?.setupFiles).toEqual(['apps/web/src/test-setup.ts']);
  });
});
