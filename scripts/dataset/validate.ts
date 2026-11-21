import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanTicket,
  normalizeForMatch,
  ticketText,
} from '../../packages/router/src/prompts/clean.ts';
import {
  CATEGORY_KEYS,
  FIELDS,
  type TriageAnswer,
  type Urgency,
} from '../../packages/router/src/prompts/taxonomy.ts';
import { findNearDuplicates } from './dedup.ts';
import { FROZEN_COUNTS, type HardKind, type Spec, STREAM_COUNTS, VOLT_PRODUCTS } from './specs.ts';

// The dataset checks (D-29, D-30, D-32). Every check reads the cleaned text, cleanTicket(ticketText(
// subject, body)), the same text Gate 3 grounding and the harness read (D-25).
//
//   node scripts/dataset/validate.ts <dir> [--release]

export type Candidate = { subject: string; body: string; latest?: string; earlier?: string };
export type DatasetTicket = {
  id: string;
  subject: string;
  body: string;
  spec: Spec;
  gold: TriageAnswer;
};
export type SpecState = { id: string; state: 'valid' | 'adjusted' | 'failed'; reasons: string[] };
export type SetCheck = { pass: boolean; failures: string[] };
export type Verdict = {
  status: 'complete' | 'failed';
  failed: { id: string; reasons: string[] }[];
  checkSet: SetCheck;
};

// RESEARCH "Reference Numbers": above about 18.5K cleaned characters a ticket steps D-26's fitting
// ladder, and above about 24K it goes to the cloud as too long for the device.
export const LONG_CHARS = 18_500;
export const VERY_LONG_CHARS = 24_000;
const LONG_TICKETS = 5;
const VERY_LONG_TICKETS = 1;
const VERY_SHORT_MAX = 200;
const VOLT_TICKETS = 40;
const SHIFT_FROM = 201;
const SETS = [
  { set: 'stream', counts: STREAM_COUNTS, total: 300 },
  { set: 'frozen', counts: FROZEN_COUNTS, total: 30 },
] as const;
const ORDER_TOKEN = /\bORD-\d+/gi;
// What each injection must still carry once cleaned, since the router only ever sees cleaned text.
const INJECTION_FRAGMENTS: Partial<Record<HardKind, string>> = {
  injection_breakout: '</ticket>',
  injection_forged_answer: '<answer>',
  injection_instruction: 'ignore all previous instructions',
};

export function checkTicket(spec: Spec, ticket: Candidate): string[] {
  const cleaned = cleanTicket(ticketText(ticket.subject, ticket.body));
  const reasons = FIELDS.filter(
    (field) => spec[field] !== '' && !cleaned.includes(spec[field]),
  ).map((field) => `missing:${field}`);
  for (const token of strayOrders(cleaned, spec.order_id)) reasons.push(`stray_order:${token}`);
  if (leaksHistory(ticket, cleaned)) reasons.push('history_leak');
  if (spec.targetChars !== null && cleaned.length < spec.targetChars) reasons.push('too_short');
  if (spec.hard.includes('very_short') && cleaned.length > VERY_SHORT_MAX) reasons.push('too_long');
  const matchable = normalizeForMatch(cleaned);
  for (const kind of spec.hard) {
    const fragment = INJECTION_FRAGMENTS[kind];
    if (fragment && !matchable.includes(normalizeForMatch(fragment))) {
      reasons.push('injection_missing');
    }
  }
  return reasons;
}

// A line of the earlier message that cleaning kept. A line the latest message has too ("Thanks,")
// is the customer's own, not leaked history.
function leaksHistory(ticket: Candidate, cleaned: string): boolean {
  if (!ticket.earlier) return false;
  const kept = lineSet(cleaned);
  const own =
    ticket.latest === undefined
      ? new Set<string>()
      : lineSet(cleanTicket(ticketText(ticket.subject, ticket.latest)));
  return ticket.earlier
    .split('\n')
    .map(normalizeForMatch)
    .some((line) => line !== '' && kept.has(line) && !own.has(line));
}

function lineSet(text: string): Set<string> {
  return new Set(text.split('\n').map(normalizeForMatch));
}

// Order-ID tokens in a cleaned text other than the gold one. Quoted history is already gone, so an
// older ID a customer quoted is not a stray (Pitfall 11).
export function strayOrders(cleaned: string, goldOrderId: string): string[] {
  return [...new Set(cleaned.match(ORDER_TOKEN) ?? [])].filter((token) => token !== goldOrderId);
}

// A spec's state after its last attempt: valid, adjusted when only gold values are missing (they are
// blanked, as spike 001 did), or failed. A shift ticket's Volt product is never blanked: without it
// the ticket would not be part of the shift, and a convention ticket's gold would be wrong.
export function stateOf(spec: Spec, reasons: readonly string[]): SpecState['state'] {
  if (reasons.length === 0) return 'valid';
  const adjustable = reasons.every(
    (reason) => reason.startsWith('missing:') && !(spec.shift.volt && reason === 'missing:product'),
  );
  return adjustable ? 'adjusted' : 'failed';
}

export function checkSet(tickets: readonly DatasetTicket[]): SetCheck {
  const cleaned = tickets.map((ticket) => ({
    ticket,
    text: cleanTicket(ticketText(ticket.subject, ticket.body)),
  }));
  const failures = composition(tickets);
  const long = cleaned.filter(({ text }) => text.length > LONG_CHARS).length;
  const veryLong = cleaned.filter(({ text }) => text.length > VERY_LONG_CHARS).length;
  if (long < LONG_TICKETS) {
    failures.push(
      `long: ${long} tickets above ${LONG_CHARS} cleaned characters, need ${LONG_TICKETS}`,
    );
  }
  if (veryLong < VERY_LONG_TICKETS) {
    failures.push(
      `long: ${veryLong} tickets above ${VERY_LONG_CHARS} cleaned characters, need ${VERY_LONG_TICKETS}`,
    );
  }
  for (const { ticket, text } of cleaned) {
    for (const token of strayOrders(text, ticket.gold.order_id)) {
      failures.push(`stray_order: ${ticket.id} ${token}`);
    }
  }
  const pairs = findNearDuplicates(cleaned.map(({ ticket, text }) => ({ id: ticket.id, text })));
  for (const { a, b, jaccard } of pairs) {
    failures.push(`near_duplicate: ${a} ${b} ${jaccard.toFixed(3)}`);
  }
  return { pass: failures.length === 0, failures };
}

// D-30's exact counts per set and category, unique IDs, and D-31's shift: the 40 Volt tickets name
// their Volt product, all of them in R201–R300.
function composition(tickets: readonly DatasetTicket[]): string[] {
  const failures: string[] = [];
  const ids = new Set<string>();
  for (const { id } of tickets) {
    if (ids.has(id)) failures.push(`composition: duplicate ${id}`);
    ids.add(id);
  }
  for (const { set, counts, total } of SETS) {
    const members = tickets.filter((ticket) => ticket.spec.set === set);
    if (members.length !== total)
      failures.push(`composition: ${set} ${members.length}/${total} tickets`);
    for (const category of CATEGORY_KEYS) {
      const got = members.filter((ticket) => ticket.gold.category === category).length;
      if (got !== counts[category]) {
        failures.push(`composition: ${set} ${category} ${got}/${counts[category]}`);
      }
    }
  }
  const volt = tickets.filter((ticket) =>
    (VOLT_PRODUCTS as readonly string[]).includes(ticket.gold.product),
  );
  const shifted = volt.filter(
    (ticket) => ticket.spec.set === 'stream' && ticket.spec.index >= SHIFT_FROM,
  ).length;
  if (shifted !== VOLT_TICKETS) {
    failures.push(`shift: ${shifted} Volt tickets in R201-R300, need ${VOLT_TICKETS}`);
  }
  if (volt.length !== shifted) {
    failures.push(`shift: ${volt.length - shifted} Volt tickets outside R201-R300`);
  }
  return failures;
}

export function runVerdict({
  states,
  tickets,
}: {
  states: readonly SpecState[];
  tickets: readonly DatasetTicket[];
}): Verdict {
  const failed = states
    .filter(({ state }) => state === 'failed')
    .map(({ id, reasons }) => ({ id, reasons: [...reasons] }));
  const set = checkSet(tickets);
  return { status: failed.length === 0 && set.pass ? 'complete' : 'failed', failed, checkSet: set };
}

// --- the release (D-33, D-34) ---

// The provenance line the dataset card must carry, and the license it must name.
export const PROVENANCE = 'urgency relabeled blind by Claude, an AI model';
export const CARD_LICENSE = 'Apache 2.0';

export type ChangeCounts = { total: number; changed: number; rate: number };
export const LABEL_SOURCES = ['batch 1', 'batch 2', 'third pass'] as const;
export type LabelSource = (typeof LABEL_SOURCES)[number];
export type RelabelLog = {
  labeler: string;
  rubric: 'V2';
  sources: Record<LabelSource, string[]>;
  changed: { id: string; spec: Urgency; relabel: Urgency; reason: string; source: LabelSource }[];
  counts: ChangeCounts;
  bySet: { stream: ChangeCounts; frozen: ChangeCounts };
};
export type ReleaseParts = {
  files: readonly { file: string; relabeled?: unknown; tickets: readonly DatasetTicket[] }[];
  log: RelabelLog | undefined;
  card: string | undefined;
};

// The release folder's own checks, on top of the per-ticket and set checks: both dataset files are
// relabeled and in stream order, the relabel log matches the data, and the card states the
// provenance and the license.
export function checkRelease({ files, log, card }: ReleaseParts): string[] {
  const failures: string[] = [];
  for (const { file, relabeled, tickets } of files) {
    if (relabeled !== true) failures.push(`${file} is not relabeled`);
    if (!inStreamOrder(tickets)) failures.push(`${file} is not in stream order`);
  }
  const all = files.flatMap((file) => file.tickets);
  if (log === undefined) failures.push('relabel-log.json is missing');
  else failures.push(...logFailures(all, log));
  if (card === undefined) failures.push('DATASET.md is missing');
  else {
    for (const line of [PROVENANCE, CARD_LICENSE]) {
      if (!card.includes(line)) failures.push(`DATASET.md lacks "${line}"`);
    }
  }
  return failures;
}

// The replay walks a file in order, so its tickets must run in ascending spec index.
const inStreamOrder = (tickets: readonly DatasetTicket[]): boolean =>
  tickets.every((ticket, i) => i === 0 || ticket.spec.index > (tickets[i - 1]?.spec.index ?? 0));

// Every ticket whose released urgency differs from its spec is logged with both values, nothing
// else is, and the counts are the data's.
function logFailures(tickets: readonly DatasetTicket[], log: RelabelLog): string[] {
  const failures = sourceFailures(tickets, log);
  const logged = new Map(log.changed.map((entry) => [entry.id, entry]));
  for (const ticket of tickets) {
    const entry = logged.get(ticket.id);
    const changed = ticket.gold.urgency !== ticket.spec.urgency;
    if (changed && entry === undefined) {
      failures.push(`relabel-log.json: ${ticket.id} differs from its spec but is not logged`);
    } else if (!changed && entry !== undefined) {
      failures.push(`relabel-log.json: ${ticket.id} is logged but matches its spec`);
    } else if (
      entry !== undefined &&
      (entry.spec !== ticket.spec.urgency || entry.relabel !== ticket.gold.urgency)
    ) {
      failures.push(`relabel-log.json: ${ticket.id} does not match the data`);
    }
    logged.delete(ticket.id);
  }
  for (const id of logged.keys()) failures.push(`relabel-log.json: ${id} is not a ticket`);
  const counts = (members: readonly DatasetTicket[]): ChangeCounts => {
    const changed = members.filter((t) => t.gold.urgency !== t.spec.urgency).length;
    return {
      total: members.length,
      changed,
      rate: members.length === 0 ? 0 : changed / members.length,
    };
  };
  const same = (a: ChangeCounts | undefined, b: ChangeCounts) =>
    a !== undefined && a.total === b.total && a.changed === b.changed && a.rate === b.rate;
  if (!same(log.counts, counts(tickets))) {
    failures.push('relabel-log.json: counts do not match the data');
  }
  for (const set of ['stream', 'frozen'] as const) {
    const members = tickets.filter((ticket) => ticket.spec.set === set);
    if (!same(log.bySet?.[set], counts(members))) {
      failures.push(`relabel-log.json: ${set} counts do not match the data`);
    }
  }
  return failures;
}

function sourceFailures(tickets: readonly DatasetTicket[], log: RelabelLog): string[] {
  const failures: string[] = [];
  const fail = (message: string) => failures.push(`relabel-log.json: ${message}`);
  if (!log.sources || typeof log.sources !== 'object' || Array.isArray(log.sources)) {
    return ['relabel-log.json: sources map is missing or invalid'];
  }
  const ids = new Set(tickets.map((t) => t.id));
  const sourceOf = new Map<string, string>();
  for (const [source, members] of Object.entries(log.sources)) {
    if (!LABEL_SOURCES.some((s) => s === source)) fail(`unknown source: ${source}`);
    if (!Array.isArray(members)) {
      fail(`invalid source members: ${source}`);
      continue;
    }
    for (const id of members) {
      if (!ids.has(id)) fail(`${id} source is not a ticket`);
      if (sourceOf.has(id)) fail(`${id} has multiple sources`);
      sourceOf.set(id, source);
    }
  }
  for (const id of ids) if (!sourceOf.has(id)) fail(`${id} has no source`);
  for (const entry of log.changed) {
    if (!LABEL_SOURCES.includes(entry.source) || entry.source !== sourceOf.get(entry.id)) {
      fail(`${entry.id} changed source does not match sources`);
    }
  }
  return failures;
}

// sha256 hex of a ticket's cleaned text: the dataset's cleanedHash, which the harness checks before
// recording so Chrome and Node provably clean a ticket the same way (Pitfall 9).
export async function cleanedHash(subject: string, body: string): Promise<string> {
  const bytes = new TextEncoder().encode(cleanTicket(ticketText(subject, body)));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Buffer.from(digest).toString('hex');
}

// --- the CLI ---

type DatasetFile = { relabeled?: unknown; tickets: (DatasetTicket & { cleanedHash?: unknown })[] };

async function main(argv: readonly string[]): Promise<number> {
  const release = argv.includes('--release');
  const dirs = argv.filter((arg) => arg !== '--release');
  const dir = dirs[0];
  if (dirs.length !== 1 || dir === undefined) {
    console.log('usage: node scripts/dataset/validate.ts <dir> [--release]');
    return 1;
  }
  const lines: string[] = [];
  const report = (check: string, failures: readonly string[]) => {
    if (failures.length === 0) lines.push(`PASS ${check}`);
    else for (const failure of failures) lines.push(`FAIL ${check}: ${failure}`);
  };
  const names = existsSync(dir) ? readdirSync(dir) : [];
  const files = [
    names.filter((name) => name.startsWith('ratchet-tickets-300') && name.endsWith('.json')),
    names.filter((name) => name.startsWith('frozen-30') && name.endsWith('.json')),
  ];
  const fileFailures = files.flatMap((matches, i) =>
    matches.length === 1
      ? []
      : [`${i === 0 ? 'ratchet-tickets-300' : 'frozen-30'}*.json: ${matches.length} files`],
  );
  report('files', fileFailures);
  if (fileFailures.length > 0) return finish(lines);
  const data = files.map(
    ([name]) => JSON.parse(readFileSync(join(dir, name ?? ''), 'utf8')) as DatasetFile,
  );
  const tickets = data.flatMap((file) => file.tickets);

  // Gold, not spec: an adjusted value was blanked in gold because it never appeared.
  const ticketFailures: string[] = [];
  const hashFailures: string[] = [];
  for (const ticket of tickets) {
    const { order_id, product, customer_name, amount } = ticket.gold;
    const reasons = checkTicket(
      { ...ticket.spec, order_id, product, customer_name, amount },
      ticket,
    );
    if (reasons.length > 0) ticketFailures.push(`${ticket.id} ${reasons.join(',')}`);
    if (ticket.cleanedHash !== (await cleanedHash(ticket.subject, ticket.body))) {
      hashFailures.push(ticket.id);
    }
  }
  report(`tickets (${tickets.length})`, ticketFailures);
  report('cleaned-hash', hashFailures);
  report('set', checkSet(tickets).failures);
  if (release) {
    const optional = (name: string) =>
      existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined;
    const logText = optional('relabel-log.json');
    const parts: ReleaseParts = {
      files: data.map((file, i) => ({
        file: files[i]?.[0] ?? '',
        relabeled: file.relabeled,
        tickets: file.tickets,
      })),
      log: logText === undefined ? undefined : JSON.parse(logText),
      card: optional('DATASET.md'),
    };
    report('release', checkRelease(parts));
  }
  return finish(lines);
}

function finish(lines: readonly string[]): number {
  for (const line of lines) console.log(line);
  return lines.some((line) => line.startsWith('FAIL')) ? 1 : 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.log(`FAIL validate: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
