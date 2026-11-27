// The trust boundary of an import (D-22, T-05-01, T-05-03): any text a person picks from disk crosses
// into the example bank and, through it, into Nano's few-shot prompts. validateBankFile reads the
// text once, and either refuses it with one code, changing nothing, or resolves a fresh, fully
// checked BankFile. It never throws: whatever the text is, the answer is a result.
//
// Every object is built field by field from the named fields, never copied from the parsed value:
// unknown keys and a `__proto__` key are ignored, so nothing the file carries reaches the bank but
// what the format names. An example is excluded when the file says so or when the router's own
// injection check flags its text now, so no file can un-exclude one.
import { RING_CAP, type TrustState } from '../core/trust.ts';
import { versionKeyParts } from '../core/version-key.ts';
import { DEMOTION } from '../policy.ts';
import type { BankEntry, Outcome } from '../ports.ts';
import { detectInjection } from '../prompts/injection.ts';
import {
  CATEGORY_KEYS,
  type Category,
  SENTIMENTS,
  type Sentiment,
  URGENCY_KEYS,
  type Urgency,
} from '../prompts/taxonomy.ts';
import {
  BANK_FILE_FORMAT,
  BANK_FILE_VERSION,
  type BankFile,
  type BankFileGroup,
  type BankFileTrust,
  MAX_EXAMPLE_CHARS,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_EXAMPLES,
  type SeedProvenance,
} from './format.ts';

// Why a file is refused, one code each; settings/bank-file-text.ts words them for the agent.
export type RefusalCode =
  | 'unreadable'
  | 'not-format'
  | 'newer-version'
  | 'too-large'
  | 'too-many'
  | 'too-long'
  | 'malformed-example'
  | 'malformed-trust'
  | 'no-examples';

export type ValidateResult =
  | {
      ok: true;
      file: BankFile;
      // How many examples the file did not mark excluded but the injection check flags now: they
      // are excluded in `file`, and the preview says how many look like instructions to Nano.
      flaggedNow: number;
    }
  | { ok: false; code: RefusalCode };

// An ID is short (a dataset ID, a UUID); a version string is a key, about 120 characters.
const MAX_ID_CHARS = 128;
const MAX_KEY_CHARS = 512;
const MAX_LINE_CHARS = 1000;
// One trust record per group at most.
const MAX_TRUST_RECORDS = 2;

class Refusal extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode) {
    super(code);
    this.name = 'Refusal';
    this.code = code;
  }
}

function refuse(code: RefusalCode): never {
  throw new Refusal(code);
}

// A named function with its return type written out, so a failed check narrows what follows it.
function malformed(): never {
  return refuse('malformed-example');
}

type Fields = Readonly<Record<string, unknown>>;

function fieldsOf(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : null;
}

function isOneOf<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && !Number.isNaN(Date.parse(value));
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

// A string of 1 to `max` characters, or the refusal `otherwise` names.
function shortText(value: unknown, max: number, otherwise: RefusalCode): string {
  if (typeof value !== 'string' || value === '' || value.length > max) return refuse(otherwise);
  return value;
}

function readExample(
  value: unknown,
  seen: { ids: Set<string>; tickets: Set<string> },
): { entry: BankEntry; flagged: boolean } {
  const fields = fieldsOf(value) ?? malformed();
  const id = shortText(fields.id, MAX_ID_CHARS, 'malformed-example');
  const ticketId = shortText(fields.ticketId, MAX_ID_CHARS, 'malformed-example');
  if (fields.task !== 'triage') malformed();
  const answer = fieldsOf(fields.output) ?? malformed();
  const { category, urgency, sentiment } = answer;
  if (!isOneOf(CATEGORY_KEYS, category)) malformed();
  if (!isOneOf(URGENCY_KEYS, urgency)) malformed();
  if (!isOneOf(SENTIMENTS, sentiment)) malformed();
  const { order_id, product, customer_name, amount } = answer;
  const { inputText, source, version } = fields;
  if (typeof inputText !== 'string' || inputText.trim() === '') malformed();
  if (
    typeof order_id !== 'string' ||
    typeof product !== 'string' ||
    typeof customer_name !== 'string' ||
    typeof amount !== 'string'
  ) {
    malformed();
  }
  if (!isOneOf(['cloud', 'agent', 'device'] as const, source)) malformed();
  if (typeof version !== 'string' || version.length > MAX_KEY_CHARS) malformed();
  const { createdAt, uses, agreeCount, disagreeCount, excluded } = fields;
  if (!isTime(createdAt)) malformed();
  if (!isCount(uses) || !isCount(agreeCount) || !isCount(disagreeCount)) malformed();
  if (typeof excluded !== 'boolean') malformed();
  if (seen.ids.has(id) || seen.tickets.has(ticketId)) malformed();
  seen.ids.add(id);
  seen.tickets.add(ticketId);
  // The cap comes after the shape: a malformed example is malformed whatever its length.
  const strings = [inputText, order_id, product, customer_name, amount];
  if (strings.some((text) => text.length > MAX_EXAMPLE_CHARS)) refuse('too-long');
  const flagged = detectInjection(inputText).flagged;
  const output = {
    category: category as Category,
    urgency: urgency as Urgency,
    sentiment: sentiment as Sentiment,
    order_id,
    product,
    customer_name,
    amount,
  };
  return {
    entry: {
      id,
      ticketId,
      task: 'triage',
      inputText,
      output,
      source,
      createdAt,
      uses,
      agreeCount,
      disagreeCount,
      excluded: excluded || flagged,
      version,
    },
    flagged: flagged && !excluded,
  };
}

function readOutcome(value: unknown): Outcome {
  const fields = fieldsOf(value) ?? refuse('malformed-trust');
  const { ticketId, category, agree, at } = fields;
  if (typeof ticketId !== 'string' || ticketId === '' || ticketId.length > MAX_ID_CHARS) {
    refuse('malformed-trust');
  }
  if (!isOneOf(CATEGORY_KEYS, category) || typeof agree !== 'boolean' || !isTime(at)) {
    refuse('malformed-trust');
  }
  return { ticketId, category: category as Category, agree, at: at as number };
}

// A list of outcomes no longer than `cap`, each for a different ticket (a ring is keyed by ticket).
function readOutcomes(value: unknown, cap: number): Outcome[] {
  if (!Array.isArray(value) || value.length > cap) return refuse('malformed-trust');
  const outcomes = value.map(readOutcome);
  if (new Set(outcomes.map((outcome) => outcome.ticketId)).size !== outcomes.length) {
    refuse('malformed-trust');
  }
  return outcomes;
}

function readTrustState(value: unknown): TrustState {
  const fields = fieldsOf(value) ?? refuse('malformed-trust');
  const ring = readOutcomes(fields.ring, RING_CAP);
  const windows = fieldsOf(fields.byCategory) ?? refuse('malformed-trust');
  const byCategory: Record<string, Outcome[]> = {};
  for (const key of Object.keys(windows)) {
    if (!isOneOf(CATEGORY_KEYS, key)) refuse('malformed-trust');
    byCategory[key] = readOutcomes(windows[key], DEMOTION.lastN);
  }
  const listed = fields.demoted;
  if (!Array.isArray(listed) || listed.length > CATEGORY_KEYS.length) refuse('malformed-trust');
  const demoted = (listed as unknown[]).map((category) => {
    if (!isOneOf(CATEGORY_KEYS, category)) return refuse('malformed-trust');
    return category;
  });
  if (new Set(demoted).size !== demoted.length) refuse('malformed-trust');
  const runs = fieldsOf(fields.streak) ?? refuse('malformed-trust');
  const streak: Record<string, number> = {};
  for (const key of Object.keys(runs)) {
    const run = runs[key];
    if (!isOneOf(CATEGORY_KEYS, key) || !isCount(run) || run > DEMOTION.lastN) {
      refuse('malformed-trust');
    }
    streak[key] = run as number;
  }
  return { ring, byCategory, demoted, streak };
}

function readTrust(value: unknown): BankFileTrust[] {
  if (!Array.isArray(value) || value.length > MAX_TRUST_RECORDS) return refuse('malformed-trust');
  const groups = new Set<BankFileGroup>();
  return value.map((item) => {
    const fields = fieldsOf(item) ?? refuse('malformed-trust');
    const { group } = fields;
    if (!isOneOf(['triage', 'urgency'] as const, group) || groups.has(group)) {
      refuse('malformed-trust');
    }
    groups.add(group as BankFileGroup);
    const versionKey = shortText(fields.versionKey, MAX_KEY_CHARS, 'malformed-trust');
    const parts = versionKeyParts(versionKey);
    if (parts === null || parts.group !== group) refuse('malformed-trust');
    return { group: group as BankFileGroup, versionKey, state: readTrustState(fields.state) };
  });
}

function readProvenance(value: unknown): SeedProvenance {
  const fields = fieldsOf(value) ?? refuse('not-format');
  const line = (field: unknown, allowEmpty = false): string => {
    if (typeof field !== 'string' || field.length > MAX_LINE_CHARS) return refuse('not-format');
    return field === '' && !allowEmpty ? refuse('not-format') : field;
  };
  const recorded = fieldsOf(fields.recorded) ?? refuse('not-format');
  const { start, end } = recorded;
  if (!isDate(start) || !isDate(end)) refuse('not-format');
  const keys = fieldsOf(fields.recordedVersionKeys) ?? refuse('not-format');
  const key = (group: BankFileGroup): string => {
    const text = shortText(keys[group], MAX_KEY_CHARS, 'not-format');
    if (versionKeyParts(text)?.group !== group) refuse('not-format');
    return text;
  };
  return {
    device: line(fields.device),
    chrome: line(fields.chrome),
    nano: line(fields.nano),
    nanoBase: line(fields.nanoBase, true),
    recorded: { start: start as string, end: end as string },
    recordedVersionKeys: { triage: key('triage'), urgency: key('urgency') },
  };
}

function read(text: string): { file: BankFile; flaggedNow: number } {
  if (typeof text !== 'string') return refuse('unreadable');
  // A string's length never passes its UTF-8 size, so a longer one is too large without encoding.
  if (text.length > MAX_IMPORT_BYTES) refuse('too-large');
  if (text.length > MAX_IMPORT_BYTES / 3 && byteLength(text) > MAX_IMPORT_BYTES) {
    refuse('too-large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return refuse('not-format');
  }
  const root = fieldsOf(parsed) ?? refuse('not-format');
  if (root.format !== BANK_FILE_FORMAT) refuse('not-format');
  const { version } = root;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    refuse('not-format');
  }
  if ((version as number) > BANK_FILE_VERSION) refuse('newer-version');
  const { exportedAt, warning, source } = root;
  if (!isDate(exportedAt)) refuse('not-format');
  if (root.containsCustomerData !== true) refuse('not-format');
  if (typeof warning !== 'string' || warning.length > MAX_LINE_CHARS) refuse('not-format');
  if (source !== 'export' && source !== 'seed') refuse('not-format');
  // Only a seed carries provenance, and only a well-formed one is a seed.
  const provenance = source === 'seed' ? readProvenance(root.provenance) : undefined;
  const list = root.examples;
  if (!Array.isArray(list)) refuse('not-format');
  if (list.length === 0) refuse('no-examples');
  if (list.length > MAX_IMPORT_EXAMPLES) refuse('too-many');
  const seen = { ids: new Set<string>(), tickets: new Set<string>() };
  const examples: BankEntry[] = [];
  let flaggedNow = 0;
  for (const item of list) {
    const got = readExample(item, seen);
    examples.push(got.entry);
    if (got.flagged) flaggedNow += 1;
  }
  const trust = root.trust === undefined ? undefined : readTrust(root.trust);
  const file: BankFile = {
    format: BANK_FILE_FORMAT,
    version: BANK_FILE_VERSION,
    exportedAt: exportedAt as string,
    containsCustomerData: true,
    warning: warning as string,
    source: source as BankFile['source'],
    ...(provenance === undefined ? {} : { provenance }),
    examples,
    ...(trust === undefined ? {} : { trust }),
  };
  return { file, flaggedNow };
}

export function validateBankFile(text: string): ValidateResult {
  try {
    return { ok: true, ...read(text) };
  } catch (error) {
    // Any other failure (a nesting too deep to parse) is a file Ratchet can't read as its own.
    return { ok: false, code: error instanceof Refusal ? error.code : 'not-format' };
  }
}
