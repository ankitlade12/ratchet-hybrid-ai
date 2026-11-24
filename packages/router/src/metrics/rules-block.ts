// The generated part of firestore.rules (D-16, research Pattern 1): the counter checks for both hour
// documents and the team policy's bounds, built from the counter schema and POLICY so the rules,
// the deltas and the client's clamp cannot drift. packages/router/scripts/gen-rules.ts writes it
// between the markers below, and a parity test fails when the committed block differs.
//
// The emulator measured the limits this shape keeps under (research "Measured limits"): one `&&`
// chain fails to compile past about 96 terms, so each function checks at most 8 keys; the
// 1,000-expression budget holds about 37 dense keys per document write on update, so each document
// keeps at most 30. Writes are dense (every key, increment(0) for unchanged ones), so update reads
// `o.k` directly, and create requires every key.
import { POLICY } from '../policy.ts';
import {
  CAPS,
  COUNTER_SCHEMA_VERSION,
  type CounterKey,
  type CounterPart,
  PART_KEYS,
} from './schema.ts';

export const RULES_BLOCK_BEGIN = '// BEGIN GENERATED BLOCK';
export const RULES_BLOCK_END = '// END GENERATED BLOCK';
// The most keys one generated function checks, and the most one hour document holds
export const RULES_CHUNK_KEYS = 8;
export const RULES_MAX_DOC_KEYS = 30;

const INDENT = '    ';

// The rules function names of each document kind's checks.
const PART_NAMES: Record<CounterPart, { prefix: string; create: string; update: string }> = {
  hours: { prefix: 'h', create: 'hoursCreateOk', update: 'hoursUpdateOk' },
  hourDetail: { prefix: 'd', create: 'detailCreateOk', update: 'detailUpdateOk' },
};

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const createCheck = (key: CounterKey) =>
  `n.${key} is int && n.${key} >= 0 && n.${key} <= ${CAPS[key]}`;
const updateCheck = (key: CounterKey) =>
  `n.${key} is int && n.${key} >= o.${key} && n.${key} - o.${key} <= ${CAPS[key]}`;

function fn(name: string, args: string, terms: readonly string[]): string {
  return [
    `${INDENT}function ${name}(${args}) {`,
    `${INDENT}  return ${terms.join(`\n${INDENT}    && `)};`,
    `${INDENT}}`,
  ].join('\n');
}

function partFunctions(part: CounterPart): string[] {
  const keys = PART_KEYS[part];
  if (keys.length > RULES_MAX_DOC_KEYS) {
    throw new RangeError(
      `${part} has ${keys.length} keys; the rules budget allows ${RULES_MAX_DOC_KEYS}`,
    );
  }
  const names = PART_NAMES[part];
  const groups = chunks(keys, RULES_CHUNK_KEYS);
  const out: string[] = [];
  const createCalls = groups.map((group, i) => {
    out.push(fn(`${names.prefix}c${i}`, 'n', group.map(createCheck)));
    return `${names.prefix}c${i}(n)`;
  });
  const updateCalls = groups.map((group, i) => {
    out.push(fn(`${names.prefix}u${i}`, 'n, o', group.map(updateCheck)));
    return `${names.prefix}u${i}(n, o)`;
  });
  const list = `[${['v', ...keys].map((key) => `'${key}'`).join(', ')}]`;
  out.push(
    fn(names.create, 'n', [
      `n.keys().hasOnly(${list})`,
      `n.keys().hasAll(${list})`,
      `n.v == ${COUNTER_SCHEMA_VERSION}`,
      ...createCalls,
    ]),
  );
  out.push(
    fn(names.update, 'n, o', [
      `n.keys().hasOnly(${list})`,
      `n.v == ${COUNTER_SCHEMA_VERSION}`,
      ...updateCalls,
    ]),
  );
  return out;
}

// The team policy document (D-31, D-32): the three values a lead may set, each within POLICY's
// bounds, who saved it and when.
function policyFunction(): string {
  const tau = POLICY.trust_tau;
  const rate = POLICY.shadow_rate;
  const window = POLICY.trust_window;
  const list = "['tau', 'shadowRate', 'window', 'updatedBy', 'updatedAt']";
  const number = (field: string, spec: { min: number; max: number; integer: boolean }) =>
    `p.${field} is ${spec.integer ? 'int' : 'number'} && p.${field} >= ${spec.min} && p.${field} <= ${spec.max}`;
  return fn('policyOk', 'p', [
    `p.keys().hasOnly(${list})`,
    `p.keys().hasAll(${list})`,
    number('tau', tau),
    number('shadowRate', rate),
    number('window', window),
    'p.updatedBy == request.auth.uid',
    'p.updatedAt == request.time',
  ]);
}

// The whole block, from its BEGIN marker line to its END marker line, indented for the body of
// `match /databases/{database}/documents`.
export function buildRulesBlock(): string {
  const counts = (part: CounterPart) => `${part} ${PART_KEYS[part].length} keys`;
  return [
    `${INDENT}${RULES_BLOCK_BEGIN}`,
    `${INDENT}// Generated from packages/router/src/metrics/schema.ts and POLICY by`,
    `${INDENT}// packages/router/scripts/gen-rules.ts; never edit it by hand.`,
    `${INDENT}// Counter schema v${COUNTER_SCHEMA_VERSION}: ${counts('hours')}, ${counts('hourDetail')}, at most ${RULES_CHUNK_KEYS} keys per function.`,
    ...partFunctions('hours'),
    ...partFunctions('hourDetail'),
    policyFunction(),
    `${INDENT}${RULES_BLOCK_END}`,
  ].join('\n');
}

// The block's line range in a rules file: its BEGIN and END marker lines, each present once and in
// order, or null.
function blockLines(text: string): { lines: string[]; begin: number; end: number } | null {
  const lines = text.split('\n');
  const begins = lines.flatMap((line, i) => (line.trim() === RULES_BLOCK_BEGIN ? [i] : []));
  const ends = lines.flatMap((line, i) => (line.trim() === RULES_BLOCK_END ? [i] : []));
  const [begin] = begins;
  const [end] = ends;
  if (begins.length !== 1 || ends.length !== 1 || begin === undefined || end === undefined) {
    return null;
  }
  return end > begin ? { lines, begin, end } : null;
}

// The committed block as it stands in a rules file, marker lines included, or null when the file
// has no single well-formed block.
export function extractRulesBlock(text: string): string | null {
  const found = blockLines(text);
  return found === null ? null : found.lines.slice(found.begin, found.end + 1).join('\n');
}

// The rules file with its block replaced by `block`; throws when the file has no single block.
export function replaceRulesBlock(text: string, block: string): string {
  const found = blockLines(text);
  if (found === null) throw new Error('firestore.rules: no single generated block to replace');
  return [...found.lines.slice(0, found.begin), block, ...found.lines.slice(found.end + 1)].join(
    '\n',
  );
}
