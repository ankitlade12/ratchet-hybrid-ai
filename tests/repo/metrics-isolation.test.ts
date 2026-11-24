// Two import fences, by static analysis (D-28, D-35, Pitfall 6):
// 1. No lab or replay module reaches the team-metrics write path: packages/router/src/lab/**,
//    packages/router/scripts/** and, once Phase 5 adds it, apps/web/src/lab/** never reach the
//    outbox, recorder or flusher (apps/web/src/metrics/) or the Firestore port
//    (apps/web/src/platform/firestore.ts) through static imports, so a replay cannot write team
//    metrics even by accident.
// 2. No module in apps/web/src imports firebase/firestore statically: it loads only through import()
//    in platform/firestore.ts, after the Workspace's first paint.
// 3. The privacy page's chunk (apps/web/src/privacy/privacy.tsx) reaches no firebase or @firebase
//    module through static imports (plan 04-07, D-35, 04-UI-SPEC §7.1, §13 P6): it is a static
//    page that works offline and boots nothing. A module that needs Firebase loads it with import().
// The walker follows relative imports and the workspace packages; `import type` and import() are not
// edges. An `import { type X }` still is: the module runs.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WORKSPACES: Record<string, string> = {
  '@ratchet/router': 'packages/router/src/index.ts',
  '@ratchet/bridge': 'packages/bridge/src/index.ts',
};
const LAB_ROOTS = ['packages/router/src/lab', 'packages/router/scripts', 'apps/web/src/lab'];
const METRICS = 'apps/web/src/metrics/';
const FIRESTORE_PORT = 'apps/web/src/platform/firestore.ts';
const FIRESTORE_PACKAGES = /^(?:firebase\/firestore(?:\/lite)?|@firebase\/firestore)(?:\/|$)/;

// Every static value import or re-export's specifier in a module's source.
function staticSpecifiers(source: string): string[] {
  const out: string[] = [];
  const patterns = [
    /\bimport\s+(type\s+)?[\w*${}\s,]+?\s+from\s*['"]([^'"]+)['"]/g,
    /\bexport\s+(type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (match[1] === undefined && match[2] !== undefined) out.push(match[2]);
    }
  }
  for (const match of source.matchAll(/\bimport\s*['"]([^'"]+)['"]/g)) {
    if (match[1] !== undefined) out.push(match[1]);
  }
  return out;
}

function sources(dir: string): string[] {
  const absolute = join(ROOT, dir);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
    .map((path) => join(dir, path))
    .filter((path) => statSync(join(ROOT, path)).isFile());
}

// The repo-relative file a specifier names from `from`, or the package name for an external one.
function target(from: string, specifier: string): { file: string } | { external: string } {
  const workspace = WORKSPACES[specifier];
  if (workspace !== undefined) return { file: workspace };
  if (!specifier.startsWith('.')) return { external: specifier };
  return { file: relative(ROOT, resolve(ROOT, dirname(from), specifier)) };
}

// A repo file's source, or null when it isn't a module this walk can read.
type Reader = (file: string) => string | null;

const readFromDisk: Reader = (file) => {
  const path = join(ROOT, file);
  return /\.tsx?$/.test(file) && existsSync(path) ? readFileSync(path, 'utf8') : null;
};

// Every repo file and external package reachable from the entries through static edges.
function reach(
  entries: readonly string[],
  read: Reader = readFromDisk,
): { files: Set<string>; externals: Set<string> } {
  const files = new Set<string>();
  const externals = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    files.add(file);
    const source = read(file);
    if (source === null) continue;
    for (const specifier of staticSpecifiers(source)) {
      const next = target(file, specifier);
      if ('external' in next) externals.add(next.external);
      else queue.push(next.file);
    }
  }
  return { files, externals };
}

describe('the lab and replay fence (D-28)', () => {
  const entries = LAB_ROOTS.flatMap(sources);

  it('walks the lab and replay modules', () => {
    expect(entries).toEqual(
      expect.arrayContaining([
        'packages/router/src/lab/lab-root.ts',
        'packages/router/scripts/replay.ts',
      ]),
    );
  });

  it('never reaches the outbox, recorder, flusher or the Firestore port', () => {
    const { files, externals } = reach(entries);
    expect(
      [...files].filter((file) => file.startsWith(METRICS) || file === FIRESTORE_PORT),
    ).toEqual([]);
    expect([...externals].filter((name) => FIRESTORE_PACKAGES.test(name))).toEqual([]);
  });

  it('would catch a lab module that imported the recorder', () => {
    const scratch = 'packages/router/src/lab/__scratch__.ts';
    const edges = staticSpecifiers(
      "import { recordTicket } from '../../../../apps/web/src/metrics/recorder.ts';",
    );
    expect(edges.map((specifier) => target(scratch, specifier))).toEqual([
      { file: 'apps/web/src/metrics/recorder.ts' },
    ]);
  });
});

describe('the lazy Firestore fence (D-35, Pitfall 6)', () => {
  it('finds no static value import of firebase/firestore in apps/web/src', () => {
    const offenders = sources('apps/web/src').flatMap((file) =>
      staticSpecifiers(readFileSync(join(ROOT, file), 'utf8'))
        .filter((specifier) => FIRESTORE_PACKAGES.test(specifier))
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(offenders).toEqual([]);
  });

  it('keeps the Firestore SDK behind import() in platform/firestore.ts', () => {
    const port = readFileSync(join(ROOT, FIRESTORE_PORT), 'utf8');
    expect(port).toContain("import('firebase/firestore')");
    expect(port).toMatch(/import type \{[^}]*\} from 'firebase\/firestore';/);
  });

  it('reads type-only imports and import() as no edge, and every other form as one', () => {
    expect(
      staticSpecifiers(
        [
          "import type { Firestore } from 'firebase/firestore';",
          "const sdk = await import('firebase/firestore');",
          "import { type Firestore } from 'firebase/firestore/lite';",
          "import * as F from '@firebase/firestore';",
          "export { doc } from 'firebase/firestore';",
          "import 'firebase/firestore';",
          'import {\n  doc,\n  getDoc,\n} from "firebase/firestore";',
        ].join('\n'),
      ),
    ).toEqual([
      'firebase/firestore/lite',
      '@firebase/firestore',
      'firebase/firestore',
      'firebase/firestore',
      'firebase/firestore',
    ]);
  });
});

describe('the privacy page fence (plan 04-07, D-35, UI-SPEC §7.1, §13 P6)', () => {
  const PAGE = 'apps/web/src/privacy/privacy.tsx';
  const FIREBASE = /^(?:firebase|@firebase)(?:\/|$)/;

  it('walks the page, its inventory and its counts, and the strip and storage they use', () => {
    const { files } = reach([PAGE]);
    expect([...files]).toEqual(
      expect.arrayContaining([
        PAGE,
        'apps/web/src/privacy/inventory.ts',
        'apps/web/src/privacy/device-counts.ts',
        'apps/web/src/workspace/status-strip.tsx',
        'apps/web/src/adapters/idb-schema.ts',
      ]),
    );
  });

  it('reaches no firebase or @firebase module through static imports', () => {
    const { externals } = reach([PAGE]);
    expect([...externals].filter((name) => FIREBASE.test(name))).toEqual([]);
  });

  it('reaches neither the team plane nor the Firestore port, which are what load Firebase', () => {
    const { files } = reach([PAGE]);
    expect(
      [...files].filter(
        (file) =>
          file === FIRESTORE_PORT ||
          file === 'apps/web/src/team/team-plane.ts' ||
          file === 'apps/web/src/app/live-root.ts' ||
          file === 'apps/web/src/platform/firebase.ts',
      ),
    ).toEqual([]);
  });

  it('would catch a Firebase import anywhere in the closure, however deep', () => {
    const sources: Record<string, string> = {
      'page.tsx': "import { thing } from './deep/a.ts';",
      'deep/a.ts': "import './b.ts';",
      'deep/b.ts': "import { initializeApp } from 'firebase/app';",
    };
    const { externals } = reach(['page.tsx'], (file) => sources[file] ?? null);
    expect([...externals].filter((name) => FIREBASE.test(name))).toEqual(['firebase/app']);
    const lazy = reach(['page.tsx'], (file) =>
      file === 'page.tsx' ? "const sdk = await import('firebase/app');" : null,
    );
    expect([...lazy.externals]).toEqual([]);
    const scoped = reach(['page.tsx'], (file) =>
      file === 'page.tsx' ? "import { x } from '@firebase/auth';" : null,
    );
    expect([...scoped.externals].filter((name) => FIREBASE.test(name))).toEqual(['@firebase/auth']);
  });
});
