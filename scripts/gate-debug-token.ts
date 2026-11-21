import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { allLocalTokens } from './lib/appcheck-tokens.ts';

// The debug-token gate (D-23). It fails a build output folder that contains one of this machine's
// App Check debug tokens, or that assigns a literal to FIREBASE_APPCHECK_DEBUG_TOKEN: either one
// would let any visitor bypass App Check. Each workspace runs it after its build, and verify and
// the Hosting predeploy run it too. It prints counts, relative paths and rule names, never what it
// matched (T-01-10).

export type TextRule = { name: 'literal-assignment' | 'literal-key'; pattern: RegExp };
export type Finding = { file: string; rule: TextRule['name'] | 'known-token' | 'unscanned' };
export type ScanResult = { findings: Finding[]; files: number };

// The App Check SDK only reads the global (typeof ... !== 'string', === 'string'), so these fire on
// writes alone: `=`, `??=`, `||=` or `&&=`, but not equality or read operators, then a quote,
// a backtick, `!0` (minified true) or
// `true`. Phase 3's judge token is assigned from storage, which they let through. The closing quote
// and the closing bracket are separate optional characters, so `g["FIREBASE_APPCHECK_DEBUG_TOKEN"]=`
// is caught too.
export const GATE_RULES: readonly TextRule[] = [
  {
    name: 'literal-assignment',
    pattern:
      /FIREBASE_APPCHECK_DEBUG_TOKEN["'`]?\]?\s*(?:\?\?|\|\||&&)?=(?!=)\s*(?:["'`]|!0\b|true\b)/,
  },
  {
    name: 'literal-key',
    pattern: /["']?FIREBASE_APPCHECK_DEBUG_TOKEN["']?\s*:\s*(?:["'`]|!0\b|true\b)/,
  },
];

// Every file under dirs, source maps included. A symlink is reported, not followed: a Hosting
// deploy follows it (firebase-tools lists files with glob's follow: true), so the content behind it
// would ship unscanned. Each dir must exist.
export function scan(dirs: readonly string[], knownTokens: Iterable<string>): ScanResult {
  const tokens = [...knownTokens];
  const findings: Finding[] = [];
  let files = 0;
  for (const dir of dirs) {
    for (const { path, regular } of entries(dir)) {
      if (regular) {
        files += 1;
        findings.push(...fileFindings(path, relative(dir, path), tokens));
      } else {
        findings.push({ file: path, rule: 'unscanned' });
      }
    }
  }
  return { findings, files };
}

function* entries(dir: string): Generator<{ path: string; regular: boolean }> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* entries(path);
    else yield { path, regular: entry.isFile() };
  }
}

// A known token counts in the file's bytes or in its name, which a deploy makes public too.
function fileFindings(file: string, name: string, tokens: readonly string[]): Finding[] {
  const bytes = readFileSync(file);
  const findings: Finding[] = [];
  if (tokens.some((token) => bytes.includes(token) || name.includes(token))) {
    findings.push({ file, rule: 'known-token' });
  }
  const text = bytes.toString('utf8');
  for (const { name: rule, pattern } of GATE_RULES) {
    if (pattern.test(text)) findings.push({ file, rule });
  }
  return findings;
}

// Exit 1 on any finding, on a missing or empty folder (a gate must never pass vacuously, Pitfall
// 15) and on a configstore it cannot read.
function main(dirs: readonly string[]): number {
  if (dirs.length === 0) {
    console.error('usage: node scripts/gate-debug-token.ts <dir>...');
    return 1;
  }
  const { tokens, unreadable } = allLocalTokens();
  if (unreadable > 0) {
    console.error('FAIL configstore unreadable');
    return 1;
  }
  console.log(`gate: ${tokens.size} known local token(s) loaded`);
  let files = 0;
  let failed = false;
  for (const dir of dirs) {
    const result = isDirectory(dir) ? scan([dir], tokens) : { findings: [], files: 0 };
    if (result.files === 0) {
      console.error(`FAIL ${shown(dir, tokens)} missing or empty`);
      failed = true;
    }
    for (const { file, rule } of result.findings)
      console.error(`FAIL ${shown(file, tokens)} ${rule}`);
    failed ||= result.findings.length > 0;
    files += result.files;
  }
  if (failed) return 1;
  console.log(`PASS gate-debug-token: ${files} files, 0 findings`);
  return 0;
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

// A path as printed: relative to the working folder, with any known token in it redacted.
function shown(path: string, tokens: ReadonlySet<string>): string {
  let text = relative(process.cwd(), path) || '.';
  for (const token of tokens) text = text.replaceAll(token, '<redacted>');
  return text;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
