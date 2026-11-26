// The post-build guard (T-03-02, D-30, D-36). verify and the Hosting predeploy run it right after
// the production build; a test build runs it with --expect-marker.
//
//   node scripts/check-build-graph.ts <dist> [--expect-marker]
//
// It fails (exit 1) when:
// - a file index.html reaches through static edges (its <script src> and modulepreload links, then
//   `import … from`, `import "…"` and `export … from`, never `import(`) contains @firebase/,
//   FirebaseError or MiniSearch: the front door loads neither Firebase nor the router, whose index
//   re-exports the lab and MiniSearch;
// - any file in <dist> contains the scripted-adapter marker, which only a test build may carry;
//   with --expect-marker, when no file does;
// - a file the lab's chunk reaches through static edges contains @firebase/ or FirebaseError (plan
//   05-01, D-05): the replay lab's recorded mode loads no Firebase. The chunk is the entry's dynamic
//   import of assets/lab-route-*.js; MiniSearch is expected in it. A build whose entry names no lab
//   chunk fails too, because the guard could not vouch for it;
// - an assets/*.js, *.css or *.woff2 file is not listed in sw.js (Workbox skips files over 2 MiB,
//   so an oversized chunk would silently drop out of the offline precache), or sw.js lists a
//   lab-pack/ path (the replay data is fetched on demand and never precached, D-02);
// - it cannot vouch for something: a missing index.html, sw.js or loaded file, code loaded from
//   outside the folder, or a symbolic link.
// It prints only file names and markers. A usage error exits 2.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

export const SCRIPTED_MARKER = 'ratchet-scripted-adapter';
export const ENTRY_MARKERS = ['@firebase/', 'FirebaseError', 'MiniSearch'] as const;
const PRECACHED = /^assets\/[^/]+\.(?:js|css|woff2)$/;
// The entry's lazy import of the replay lab's route chunk: the bundler names it after the lazily
// imported module, lab/lab-route.tsx, and quotes its path with a backtick.
export const LAB_CHUNK = /\bimport\(\s*(["'`])(\.{0,2}\/[^"'`\n]*lab-route-[^"'`\n/]*\.js)\1\s*\)/g;
const LAB_MARKERS = ['@firebase/', 'FirebaseError'] as const;
const USAGE = 'usage: node scripts/check-build-graph.ts <dist> [--expect-marker]';

// Static module edges in built JavaScript. A dynamic import( never matches: its quote follows a
// parenthesis, and import.meta has no quote at all.
const STATIC_EDGES = [
  /\bimport\s*(?:[\w$]+\s*,?\s*)?(?:\{[^}]*\}|\*\s*as\s+[\w$]+)?\s*from\s*(["'])([^"'\n]+)\1/g,
  /\bimport\s*(["'])([^"'\n]+)\1/g,
  /\bexport\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(["'])([^"'\n]+)\1/g,
];

// Every regular file under root, as sorted folder-relative POSIX paths. A link is reported instead:
// the guard cannot vouch for what it points at, and Hosting's upload follows links.
function walk(root: string, failures: string[]): string[] {
  const files: string[] = [];
  const visit = (dir: string) => {
    const entries = readdirSync(join(root, dir), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        failures.push(`${path} is a symbolic link, which the check does not follow`);
      } else if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile()) {
        files.push(path);
      }
    }
  };
  visit('');
  return files;
}

function attribute(attributes: string, name: string): string | undefined {
  const match = attributes.match(
    new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, 'i'),
  );
  return match === null ? undefined : (match[1] ?? match[2] ?? match[3]);
}

// What index.html loads as code: every <script src>, module or classic, and every modulepreload.
function htmlRefs(html: string): string[] {
  const refs: string[] = [];
  for (const [, attributes = ''] of html.matchAll(/<script\b([^>]*)>/gi)) {
    const src = attribute(attributes, 'src');
    if (src !== undefined) refs.push(src);
  }
  for (const [, attributes = ''] of html.matchAll(/<link\b([^>]*)>/gi)) {
    const rel = (attribute(attributes, 'rel') ?? '').toLowerCase().split(/\s+/);
    const href = attribute(attributes, 'href');
    if (rel.includes('modulepreload') && href !== undefined) refs.push(href);
  }
  return refs;
}

// A reference resolved to a folder path, or null when it points outside the folder: another
// origin, a bare module name (JavaScript only; in HTML a plain path is relative), or above the root.
function resolve(from: string, ref: string, javascript: boolean): string | null {
  if (/^[a-z][a-z\d+.-]*:/i.test(ref) || ref.startsWith('//')) return null;
  if (javascript && !/^\.{0,2}\//.test(ref)) return null;
  const path = ref.split(/[?#]/)[0] ?? '';
  const joined = path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(from), path);
  const normalized = posix.normalize(joined);
  return normalized === '..' || normalized.startsWith('../') ? null : normalized;
}

// The files index.html reaches through static edges, each checked for the entry markers.
function checkEntryGraph(root: string, files: Set<string>, failures: string[]): string[] {
  if (!files.has('index.html')) {
    failures.push('entry graph: index.html is missing');
    return [];
  }
  const reached: string[] = [];
  const reach = (from: string, path: string, verb: string) => {
    if (!files.has(path)) failures.push(`entry graph: ${from} ${verb} ${path}, which is missing`);
    else if (!reached.includes(path)) reached.push(path);
  };
  for (const ref of htmlRefs(readFileSync(join(root, 'index.html'), 'utf8'))) {
    const path = resolve('index.html', ref, false);
    if (path === null) failures.push('entry graph: index.html loads a script from another origin');
    else reach('index.html', path, 'loads');
  }
  // The loop also visits files that reach() appends while it runs.
  for (const file of reached) {
    const code = readFileSync(join(root, file), 'utf8');
    for (const marker of ENTRY_MARKERS) {
      if (code.includes(marker)) failures.push(`entry graph: ${file} contains ${marker}`);
    }
    if (!/\.m?js$/.test(file)) continue;
    for (const edge of STATIC_EDGES) {
      for (const [, , specifier = ''] of code.matchAll(edge)) {
        const path = resolve(file, specifier, true);
        if (path === null) {
          failures.push(`entry graph: ${file} imports a module from outside the folder`);
        } else {
          reach(file, path, 'imports');
        }
      }
    }
  }
  return reached;
}

// The lab chunk's static graph, from the entry's dynamic import of it: no Firebase (plan 05-01, D-05).
function checkLabChunk(
  root: string,
  files: Set<string>,
  reached: readonly string[],
  failures: string[],
): number {
  const chunks = new Set<string>();
  for (const file of reached.filter((name) => /\.m?js$/.test(name))) {
    for (const [, , specifier = ''] of readFileSync(join(root, file), 'utf8').matchAll(LAB_CHUNK)) {
      const path = resolve(file, specifier, true);
      if (path !== null && files.has(path)) chunks.add(path);
      else failures.push(`lab chunk: ${file} names ${specifier}, which is missing`);
    }
  }
  if (chunks.size === 0) {
    failures.push('lab chunk: the entry chunk names no lab-route chunk');
    return 0;
  }
  const seen = new Set<string>();
  const queue = [...chunks];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const code = readFileSync(join(root, file), 'utf8');
    for (const marker of LAB_MARKERS) {
      if (code.includes(marker)) failures.push(`lab chunk: ${file} contains ${marker}`);
    }
    for (const edge of STATIC_EDGES) {
      for (const [, , specifier = ''] of code.matchAll(edge)) {
        const path = resolve(file, specifier, true);
        if (path === null)
          failures.push(`lab chunk: ${file} imports a module from outside the folder`);
        else if (!files.has(path))
          failures.push(`lab chunk: ${file} imports ${path}, which is missing`);
        else queue.push(path);
      }
    }
  }
  return seen.size;
}

function checkScriptedMarker(
  root: string,
  files: string[],
  expectMarker: boolean,
  failures: string[],
): boolean {
  const marked = files.filter((file) => readFileSync(join(root, file)).includes(SCRIPTED_MARKER));
  if (expectMarker && marked.length === 0) {
    failures.push(`scripted adapter: no file contains ${SCRIPTED_MARKER}`);
  }
  if (!expectMarker) {
    for (const file of marked)
      failures.push(`scripted adapter: ${file} contains ${SCRIPTED_MARKER}`);
  }
  return marked.length > 0;
}

// Every precached asset must be a string in sw.js, as Workbox's precacheAndRoute lists it.
function checkPrecache(root: string, files: string[], failures: string[]): number {
  if (!files.includes('sw.js')) {
    failures.push('precache: sw.js is missing');
    return 0;
  }
  const listed = new Set(
    [...readFileSync(join(root, 'sw.js'), 'utf8').matchAll(/"([^"\\\n]*)"|'([^'\\\n]*)'/g)].map(
      ([, double, single]) => (double ?? single ?? '').replace(/^\.?\//, ''),
    ),
  );
  const assets = files.filter((file) => PRECACHED.test(file));
  for (const file of assets) {
    if (!listed.has(file)) failures.push(`precache: ${file} is not in sw.js`);
  }
  // The replay data is fetched on demand and never precached (D-02).
  for (const path of listed) {
    if (/(?:^|\/)lab-pack\//.test(path)) failures.push(`precache: sw.js lists ${path}`);
  }
  return assets.length;
}

export function main(args: readonly string[]): number {
  const flags = args.filter((arg) => arg.startsWith('--'));
  const [root, ...extra] = args.filter((arg) => !arg.startsWith('--'));
  if (
    root === undefined ||
    extra.length > 0 ||
    flags.some((flag) => flag !== '--expect-marker') ||
    statSync(root, { throwIfNoEntry: false })?.isDirectory() !== true
  ) {
    console.error(USAGE);
    return 2;
  }
  const expectMarker = flags.includes('--expect-marker');
  const failures: string[] = [];
  const files = walk(root, failures);
  const reachedFiles = checkEntryGraph(root, new Set(files), failures);
  const reached = reachedFiles.length;
  checkLabChunk(root, new Set(files), reachedFiles, failures);
  const marked = checkScriptedMarker(root, files, expectMarker, failures);
  const precached = checkPrecache(root, files, failures);
  if (failures.length > 0) {
    for (const failure of new Set(failures)) console.error(`FAIL ${failure}`);
    return 1;
  }
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  console.log(
    `build-graph: ok: ${count(reached, 'file')} reached from index.html, ${count(precached, 'asset')} precached, scripted adapter ${marked ? 'present' : 'absent'}`,
  );
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
