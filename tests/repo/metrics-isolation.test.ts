// Import fences, by static analysis (D-28, D-35, D-05, D-06, Pitfall 6):
// 1. No lab or replay module reaches the team-metrics write path: every Phase 5 folder and file named
//    at planning (the lab, the evaluation, the pack builder, the bank file and the seed, their
//    Settings dialogs) and packages/router/scripts never reach the outbox, recorder or flusher
//    (apps/web/src/metrics/) or the Firestore port (apps/web/src/platform/firestore.ts) through
//    static imports, so a replay or an import cannot write team metrics even by accident. A path not
//    created yet is listed and skipped until it exists.
// 2. No module in apps/web/src imports firebase/firestore statically: it loads only through import()
//    in platform/firestore.ts, after the Workspace's first paint.
// 3. The privacy page's chunk (apps/web/src/privacy/privacy.tsx) reaches no firebase or @firebase
//    module through static imports (plan 04-07, D-35, 04-UI-SPEC §7.1, §13 P6): it is a static
//    page that works offline and boots nothing. A module that needs Firebase loads it with import().
// 4. The lab reads its data from /lab-pack/ only: no lab module's code names /datasets/, which
//    vite preview and the Hosting emulator serve and Hosting doesn't (plan 05-01, D-02, Pitfall 6).
// 5. No lab module, live mode included, can open the agent's `ratchet` database: nothing under
//    apps/web/src/lab reaches the database's opener, the Workspace runtime or the live root, by a
//    static edge or by its own import() (plan 05-01, D-06, D-13).
// The walker follows relative imports and the workspace packages; `import type` and import() are not
// edges. An `import { type X }` still is: the module runs.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WORKSPACES: Record<string, string> = {
  '@ratchet/router': 'packages/router/src/index.ts',
  // The bank file's subpath export (plan 05-02), so the walker follows it instead of treating it as
  // an external package.
  '@ratchet/router/bank-file': 'packages/router/src/bank-file/index.ts',
  '@ratchet/bridge': 'packages/bridge/src/index.ts',
};
// Every Phase 5 module path named at planning: a folder (every module under it) or one file.
const PHASE_5_PATHS = [
  'apps/web/src/lab',
  'packages/router/src/lab',
  'packages/router/src/bank-file',
  'packages/router/scripts/eval.ts',
  'scripts/lab-pack.ts',
  'apps/web/src/app/bank-file-actions.ts',
  'apps/web/src/app/seed-label.ts',
  'apps/web/src/app/sample-inbox.ts',
  'apps/web/src/settings/export-dialog.tsx',
  'apps/web/src/settings/import-dialog.tsx',
  'apps/web/src/settings/sample-inbox-dialog.tsx',
] as const;
const LAB_ROOTS = ['packages/router/scripts', ...PHASE_5_PATHS];
const LAB_WEB = 'apps/web/src/lab';
// What opens the agent's `ratchet` database or boots what does: the schema's opener, the Workspace
// runtime and the live root.
const DATABASE_OPENERS = [
  'apps/web/src/adapters/idb-schema.ts',
  'apps/web/src/app/runtime.ts',
  'apps/web/src/app/live-root.ts',
];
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

// A root is a folder (every module under it) or one file; a path that is not created yet is skipped.
function rootFiles(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const absolute = join(ROOT, path);
    if (!existsSync(absolute)) return [];
    return statSync(absolute).isFile() ? [path] : sources(path);
  });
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
  const entries = rootFiles(LAB_ROOTS);

  it('walks the lab and replay modules', () => {
    expect(entries).toEqual(
      expect.arrayContaining([
        'packages/router/src/lab/lab-root.ts',
        'packages/router/scripts/replay.ts',
        'apps/web/src/lab/lab-route.tsx',
        'scripts/lab-pack.ts',
      ]),
    );
  });

  it('lists every Phase 5 module path named at planning, those not created yet included', () => {
    expect(PHASE_5_PATHS).toEqual([
      'apps/web/src/lab',
      'packages/router/src/lab',
      'packages/router/src/bank-file',
      'packages/router/scripts/eval.ts',
      'scripts/lab-pack.ts',
      'apps/web/src/app/bank-file-actions.ts',
      'apps/web/src/app/seed-label.ts',
      'apps/web/src/app/sample-inbox.ts',
      'apps/web/src/settings/export-dialog.tsx',
      'apps/web/src/settings/import-dialog.tsx',
      'apps/web/src/settings/sample-inbox-dialog.tsx',
    ]);
  });

  it('follows the bank file’s subpath export to its module instead of treating it as external', () => {
    expect(target('apps/web/src/app/bank-file-actions.ts', '@ratchet/router/bank-file')).toEqual({
      file: 'packages/router/src/bank-file/index.ts',
    });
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

// The code of a module without its comments, so a comment that says where the data does not live
// is not mistaken for a path that reads it.
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

// A string in code that names the datasets folder, which the lab must never read from.
const NAMES_DATASETS = /['"`][^'"`\n]*\/datasets\//;

describe('the lab reads its data from /lab-pack/ only (plan 05-01, D-02, Pitfall 6)', () => {
  const lab = sources(LAB_WEB);

  it('walks the lab’s own modules', () => {
    expect(lab).toEqual(
      expect.arrayContaining([
        `${LAB_WEB}/lab-route.tsx`,
        `${LAB_WEB}/lab-run.ts`,
        `${LAB_WEB}/pack-loader.ts`,
      ]),
    );
  });

  it('names no /datasets/ path in any lab module’s code', () => {
    const offenders = lab.filter((file) =>
      NAMES_DATASETS.test(withoutComments(readFileSync(join(ROOT, file), 'utf8'))),
    );
    expect(offenders).toEqual([]);
  });

  it('would catch a string that names the datasets folder, and not a comment that says it is avoided', () => {
    expect(
      NAMES_DATASETS.test(withoutComments("const url = '/datasets/ratchet-tickets-300.json';")),
    ).toBe(true);
    expect(NAMES_DATASETS.test(withoutComments('fetch(`/datasets/frozen-30.json`);'))).toBe(true);
    expect(
      NAMES_DATASETS.test(
        withoutComments("// never read /datasets/ here\nconst url = '/lab-pack/manifest.json';"),
      ),
    ).toBe(false);
    expect(NAMES_DATASETS.test(withoutComments('/* not /datasets/ */ const a = 1;'))).toBe(false);
  });
});

// The files a module names in an import() call, resolved: not a static edge, but it can still open
// the database.
function dynamicTargets(file: string, source: string): string[] {
  return [...source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].flatMap((match) => {
    const next = target(file, match[1] ?? '');
    return 'file' in next ? [next.file] : [];
  });
}

describe('the lab never opens the agent’s database (plan 05-01, D-06, D-13)', () => {
  const lab = sources(LAB_WEB);
  // Each lab module is its own root, so a module loaded lazily, such as live mode, is walked too, and
  // so is whatever a lab module loads with import().
  const lazy = lab.flatMap((file) => dynamicTargets(file, readFileSync(join(ROOT, file), 'utf8')));

  it('reaches neither the database’s opener, the Workspace runtime nor the live root by a static edge', () => {
    const { files } = reach([...lab, ...lazy]);
    expect([...files].filter((file) => DATABASE_OPENERS.includes(file))).toEqual([]);
  });

  it('names none of them in an import() call', () => {
    expect(lazy.filter((file) => DATABASE_OPENERS.includes(file))).toEqual([]);
  });

  it('may still be reached by the bank file’s and the seed’s own modules outside the lab', () => {
    // apps/web/src/app/{bank-file-actions,seed-label}.ts write the bank, so they open the database;
    // the fence is for apps/web/src/lab only.
    const { files } = reach(['apps/web/src/privacy/privacy.tsx']);
    expect(files.has('apps/web/src/adapters/idb-schema.ts')).toBe(true);
  });

  it('would catch a lab module that imported the opener, the runtime or the live root, or loaded one lazily', () => {
    const sources: Record<string, string> = {
      'apps/web/src/lab/a.ts': "import { openRatchetDb } from '../adapters/idb-schema.ts';",
      'apps/web/src/lab/b.ts': "import './deeper.ts';",
      'apps/web/src/lab/deeper.ts': "import { createRuntime } from '../app/runtime.ts';",
      'apps/web/src/lab/c.ts': "const live = () => import('../app/live-root.ts');",
    };
    const read: Reader = (file) => sources[file] ?? null;
    for (const [entry, opener] of [
      ['apps/web/src/lab/a.ts', 'apps/web/src/adapters/idb-schema.ts'],
      ['apps/web/src/lab/b.ts', 'apps/web/src/app/runtime.ts'],
    ] as const)
      expect(reach([entry], read).files.has(opener)).toBe(true);
    expect(dynamicTargets('apps/web/src/lab/c.ts', sources['apps/web/src/lab/c.ts'] ?? '')).toEqual(
      ['apps/web/src/app/live-root.ts'],
    );
  });
});
