// Blind-relabel tooling (D-33, T-02-11). A relabel batch must hold only ticket IDs and cleaned
// text; this proves it, renders the batch so a long ticket is read whole, and checks that the
// label file has exactly one well-formed label per batch ID. Output is counts, IDs and key names
// only: never ticket text, never the value of any field.
//
//   node scripts/dataset/relabel-check.ts --render <batch.json> <out.txt>
//   node scripts/dataset/relabel-check.ts --labels <batch.json> <labels.jsonl>

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** A relabel batch record: a ticket ID and its cleaned text, nothing else. */
export interface BatchRecord {
  readonly id: string;
  readonly text: string;
}

const RECORD_KEYS: ReadonlySet<string> = new Set(['id', 'text']);
const URGENCIES: ReadonlySet<string> = new Set(['low', 'medium', 'high']);
const MAX_LINE = 160;
const MAX_REASON_WORDS = 25;
// Ticket text is indented, so no line of it can pose as an `=== <id> ===` header (T-02-12).
const INDENT = '  ';

interface ParsedBatch {
  readonly records: readonly BatchRecord[];
  readonly issues: readonly string[];
}

interface RecordCheck {
  readonly record: BatchRecord | null;
  readonly issues: readonly string[];
}

interface LabelLine {
  readonly id: string;
  readonly urgency: unknown;
  readonly reason: unknown;
}

function isPlainObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkRecord(value: unknown, position: number): RecordCheck {
  if (!isPlainObject(value))
    return { record: null, issues: [`record ${position}: not a JSON object`] };
  const fields = new Map<string, unknown>(Object.entries(value));
  const id = fields.get('id');
  const text = fields.get('text');
  const hasId = typeof id === 'string' && id !== '';
  const name = hasId ? id : `record ${position}`;
  const issues: string[] = [];
  if (!hasId) issues.push(`${name}: id must be a non-empty string`);
  for (const key of fields.keys()) {
    if (!RECORD_KEYS.has(key)) issues.push(`${name}: unexpected key ${JSON.stringify(key)}`);
  }
  if (typeof text !== 'string') issues.push(`${name}: text must be a string`);
  const record = issues.length === 0 && typeof text === 'string' ? { id: name, text } : null;
  return { record, issues };
}

function parseBatch(raw: unknown): ParsedBatch {
  if (!Array.isArray(raw)) return { records: [], issues: ['batch is not a JSON array'] };
  const values: readonly unknown[] = raw;
  const records: BatchRecord[] = [];
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    const checked = checkRecord(value, index + 1);
    issues.push(...checked.issues);
    if (checked.record === null) continue;
    if (seen.has(checked.record.id)) {
      issues.push(`${checked.record.id}: duplicate id`);
      continue;
    }
    seen.add(checked.record.id);
    records.push(checked.record);
  }
  return { records, issues };
}

/** Issues with a parsed batch: anything but an array of `{ id, text }` records with unique IDs. */
export function checkBatchRecords(records: unknown): string[] {
  return [...parseBatch(records).issues];
}

function splitLongWord(word: string, width: number): string[] {
  if (word.length <= width) return [word];
  const parts: string[] = [];
  let part = '';
  for (const char of word) {
    if (part.length + char.length > width) {
      parts.push(part);
      part = '';
    }
    part += char;
  }
  parts.push(part);
  return parts;
}

function wrapLine(line: string, width: number): string[] {
  const words = line
    .split(/\s+/)
    .filter((word) => word !== '')
    .flatMap((word) => splitLongWord(word, width));
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (current === '') current = word;
    else if (current.length + 1 + word.length <= width) current = `${current} ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
}

function renderText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .flatMap((line) => wrapLine(line, MAX_LINE - INDENT.length))
    .map((line) => (line === '' ? '' : `${INDENT}${line}`));
}

/** The batch as text: an `=== <id> ===` header per ticket, its text wrapped to 160 columns. */
export function renderBatch(records: readonly BatchRecord[]): string {
  const blocks = records.map((record) =>
    [`=== ${record.id} ===`, ...renderText(record.text)].join('\n'),
  );
  return `${blocks.join('\n\n')}\n`;
}

function parseLabelLine(line: string): LabelLine | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isPlainObject(value)) return null;
  const fields = new Map<string, unknown>(Object.entries(value));
  const id = fields.get('id');
  if (typeof id !== 'string' || id === '') return null;
  return { id, urgency: fields.get('urgency'), reason: fields.get('reason') };
}

function labelIssues(label: LabelLine): string[] {
  const issues: string[] = [];
  if (typeof label.urgency !== 'string' || !URGENCIES.has(label.urgency)) {
    issues.push(`${label.id}: urgency must be low, medium or high`);
  }
  const words =
    typeof label.reason === 'string' ? label.reason.split(/\s+/).filter((w) => w !== '').length : 0;
  if (words === 0) issues.push(`${label.id}: reason is empty`);
  if (words > MAX_REASON_WORDS) {
    issues.push(`${label.id}: reason has ${words} words, max ${MAX_REASON_WORDS}`);
  }
  return issues;
}

/** Issues with label lines: each batch ID needs exactly one line with a valid urgency and reason. */
export function checkLabels(batch: readonly BatchRecord[], lines: readonly string[]): string[] {
  const counts = new Map<string, number>(batch.map((record) => [record.id, 0]));
  const issues: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    const label = parseLabelLine(line);
    if (label === null) {
      issues.push(`line ${index + 1}: not a JSON object with a string id`);
      continue;
    }
    const count = counts.get(label.id);
    if (count === undefined) {
      issues.push(`${label.id}: not in the batch`);
      continue;
    }
    counts.set(label.id, count + 1);
    issues.push(...labelIssues(label));
  }
  for (const [id, count] of counts) {
    if (count === 0) issues.push(`${id}: no label line`);
    if (count > 1) issues.push(`${id}: ${count} label lines, expected 1`);
  }
  return issues;
}

function readBatch(path: string): ParsedBatch {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { records: [], issues: [`${path}: cannot read a JSON batch`] };
  }
  return parseBatch(raw);
}

function fail(issues: readonly string[]): number {
  for (const issue of issues) console.log(`FAIL ${issue}`);
  return 1;
}

function render(batchPath: string, outPath: string): number {
  const { records, issues } = readBatch(batchPath);
  if (issues.length > 0) return fail(issues);
  writeFileSync(outPath, renderBatch(records));
  console.log(`rendered ${records.length} tickets to ${outPath}`);
  return 0;
}

function verifyLabels(batchPath: string, labelsPath: string): number {
  const { records, issues } = readBatch(batchPath);
  if (issues.length > 0) return fail(issues);
  let text: string;
  try {
    text = readFileSync(labelsPath, 'utf8');
  } catch {
    return fail([`${labelsPath}: cannot read`]);
  }
  const labelProblems = checkLabels(records, text.split(/\r?\n/));
  if (labelProblems.length > 0) return fail(labelProblems);
  console.log(`PASS relabel ${records.length}/${records.length}`);
  return 0;
}

function main(args: readonly string[]): number {
  const [mode, batchPath, otherPath] = args;
  if (args.length === 3 && batchPath !== undefined && otherPath !== undefined) {
    if (mode === '--render') return render(batchPath, otherPath);
    if (mode === '--labels') return verifyLabels(batchPath, otherPath);
  }
  console.error(
    'usage: relabel-check.ts --render <batch.json> <out.txt> | --labels <batch.json> <labels.jsonl>',
  );
  return 2;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntryPoint()) process.exitCode = main(process.argv.slice(2));
