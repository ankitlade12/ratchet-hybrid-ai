import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanTicket, ticketText } from '../../packages/router/src/prompts/clean.ts';
import {
  CATEGORY_KEYS,
  URGENCY_KEYS,
  type Urgency,
} from '../../packages/router/src/prompts/taxonomy.ts';
import { type BatchRecord, checkBatchRecords, checkLabels, renderBatch } from './relabel-check.ts';
import type { ChangeCounts, DatasetTicket, RelabelLog } from './validate.ts';

// Merges the two blind relabel batches (D-33) into the released dataset (D-34). A label counts only
// if it was given the released text: every batch text must hash to its ticket's cleanedHash, and
// each batch must still be what its labeler read. Any problem stops the run before a file is written.
//
//   node scripts/dataset/apply-relabel.ts [--work .work/dataset] [--out apps/web/public/datasets]

export const LABELER = 'Claude (blind: ticket ID and cleaned text only, V2 rubric)';

export type PreTicket = DatasetTicket & {
  cleanedHash: string;
  adjusted: string[];
  attempts: number;
};
export type PreFile = {
  generatedAt: string;
  generator: string;
  thinking: string;
  seed: number;
  tickets: PreTicket[];
};
export type Label = { id: string; urgency: Urgency; reason: string };
export type ReleaseFile = {
  name: string;
  version: 1;
  license: 'Apache-2.0';
  generatedAt: string;
  generator: string;
  thinking: string;
  seed: number;
  relabeled: true;
  labeler: string;
  tickets: PreTicket[];
};
export type Release = { stream: ReleaseFile; frozen: ReleaseFile; log: RelabelLog };

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export function applyRelabel(
  pre: { stream: PreFile; frozen: PreFile },
  labels: readonly Label[],
  batches: readonly BatchRecord[],
): Release {
  const byId = new Map(
    [...pre.stream.tickets, ...pre.frozen.tickets].map((ticket) => [ticket.id, ticket]),
  );
  const shown = new Set<string>();
  for (const { id, text } of batches) {
    const ticket = byId.get(id);
    if (ticket === undefined) throw new Error(`unknown relabel text id: ${id}`);
    if (shown.has(id)) throw new Error(`duplicate relabel text: ${id}`);
    if (sha256(text) !== ticket.cleanedHash) throw new Error(`stale relabel text: ${id}`);
    shown.add(id);
  }
  const labelOf = new Map<string, Label>();
  for (const label of labels) {
    if (!byId.has(label.id)) throw new Error(`unknown label id: ${label.id}`);
    if (labelOf.has(label.id)) throw new Error(`duplicate label: ${label.id}`);
    labelOf.set(label.id, label);
  }
  const relabeled = (file: PreFile): { tickets: PreTicket[]; changed: RelabelLog['changed'] } => {
    const changed: RelabelLog['changed'] = [];
    const tickets = file.tickets.map((ticket) => {
      if (!shown.has(ticket.id)) throw new Error(`no relabel text: ${ticket.id}`);
      const label = labelOf.get(ticket.id);
      if (label === undefined) throw new Error(`missing label: ${ticket.id}`);
      if (label.urgency !== ticket.spec.urgency) {
        changed.push({
          id: ticket.id,
          spec: ticket.spec.urgency,
          relabel: label.urgency,
          reason: label.reason,
        });
      }
      return { ...ticket, gold: { ...ticket.gold, urgency: label.urgency } };
    });
    return { tickets, changed };
  };
  const stream = relabeled(pre.stream);
  const frozen = relabeled(pre.frozen);
  const counts = (total: number, changed: number): ChangeCounts => ({
    total,
    changed,
    rate: total === 0 ? 0 : changed / total,
  });
  return {
    stream: releaseFile('ratchet-tickets-300', pre.stream, stream.tickets),
    frozen: releaseFile('frozen-30', pre.frozen, frozen.tickets),
    log: {
      labeler: LABELER,
      rubric: 'V2',
      changed: [...stream.changed, ...frozen.changed],
      counts: counts(
        stream.tickets.length + frozen.tickets.length,
        stream.changed.length + frozen.changed.length,
      ),
      bySet: {
        stream: counts(stream.tickets.length, stream.changed.length),
        frozen: counts(frozen.tickets.length, frozen.changed.length),
      },
    },
  };
}

function releaseFile(name: string, file: PreFile, tickets: PreTicket[]): ReleaseFile {
  return {
    name,
    version: 1,
    license: 'Apache-2.0',
    generatedAt: file.generatedAt,
    generator: file.generator,
    thinking: file.thinking,
    seed: file.seed,
    relabeled: true,
    labeler: LABELER,
    tickets,
  };
}

// --- the numbers the dataset card quotes ---

const SHIFT_FROM = 201;

// Counts of each value pick gives, starting from zero for every key listed.
function tally(
  tickets: readonly PreTicket[],
  pick: (ticket: PreTicket) => string | readonly string[],
  keys: readonly string[] = [],
): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(keys.map((key) => [key, 0]));
  for (const ticket of tickets) {
    for (const value of [pick(ticket)].flat()) counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

const cleanedLength = (ticket: PreTicket): number =>
  cleanTicket(ticketText(ticket.subject, ticket.body)).length;

function urgencySummary(tickets: readonly PreTicket[]) {
  return {
    tickets: tickets.length,
    urgency: tally(tickets, (t) => t.gold.urgency, URGENCY_KEYS),
    specUrgency: tally(tickets, (t) => t.spec.urgency, URGENCY_KEYS),
    changed: tickets.filter((t) => t.gold.urgency !== t.spec.urgency).length,
  };
}

function setSummary(tickets: readonly PreTicket[]) {
  const lengths = tickets.map(cleanedLength).sort((a, b) => a - b);
  return {
    ...urgencySummary(tickets),
    category: tally(tickets, (t) => t.gold.category, CATEGORY_KEYS),
    messy: tickets.filter((t) => t.spec.messiness.length > 0).length,
    messiness: tally(tickets, (t) => t.spec.messiness),
    hardCases: tickets.filter((t) => t.spec.hard.length > 0).length,
    hard: tally(tickets, (t) => t.spec.hard),
    cleanedChars: {
      min: lengths[0] ?? 0,
      median: lengths[Math.floor(lengths.length / 2)] ?? 0,
      max: lengths[lengths.length - 1] ?? 0,
    },
  };
}

export function releaseSummary({ stream, frozen, log }: Release) {
  const volt = stream.tickets.filter((t) => t.spec.shift.volt);
  const convention = volt.filter((t) => t.spec.shift.convention !== 'none');
  return {
    stream: setSummary(stream.tickets),
    frozen: setSummary(frozen.tickets),
    long: stream.tickets
      .filter((t) => t.spec.messiness.includes('long'))
      .map((t) => ({ id: t.id, targetChars: t.spec.targetChars, cleanedChars: cleanedLength(t) })),
    shift: {
      before: urgencySummary(stream.tickets.filter((t) => t.spec.index < SHIFT_FROM)),
      after: urgencySummary(stream.tickets.filter((t) => t.spec.index >= SHIFT_FROM)),
      volt: volt.length,
      voltProducts: tally(volt, (t) => t.gold.product),
      convention: tally(convention, (t) => t.spec.shift.convention),
    },
    adjusted: [...stream.tickets, ...frozen.tickets].filter((t) => t.adjusted.length > 0).length,
    change: { overall: log.counts, ...log.bySet },
  };
}

// --- the CLI ---

const BATCHES = [1, 2] as const;

function isBatch(value: unknown): value is BatchRecord[] {
  return checkBatchRecords(value).length === 0;
}

// A line checkLabels has already passed: a JSON object with an id from its batch, an urgency of
// low, medium or high, and a reason.
function toLabel(line: string): Label {
  const { id, urgency, reason } = JSON.parse(line);
  return { id, urgency, reason };
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 1)}\n`);
}

function main(argv: readonly string[]): number {
  const flag = (name: string, fallback: string) => {
    const at = argv.indexOf(name);
    return at === -1 ? fallback : (argv[at + 1] ?? fallback);
  };
  const work = flag('--work', '.work/dataset');
  const out = flag('--out', 'apps/web/public/datasets');
  const read = (name: string) => readFileSync(join(work, name), 'utf8');
  const failures: string[] = [];
  const records: BatchRecord[] = [];
  const labels: Label[] = [];
  for (const n of BATCHES) {
    const batchName = `relabel-batch-${n}.json`;
    const raw: unknown = JSON.parse(read(batchName));
    if (!isBatch(raw)) {
      failures.push(...checkBatchRecords(raw).map((issue) => `${batchName}: ${issue}`));
      continue;
    }
    // The labeler read this rendering. A batch rewritten since then holds texts no label was given.
    if (read(`relabel-batch-${n}.txt`) !== renderBatch(raw)) {
      failures.push(`relabel-batch-${n}.txt is not the rendering of ${batchName}`);
    }
    const labelName = `relabel-output-${n}.jsonl`;
    const lines = read(labelName).split(/\r?\n/);
    const issues = checkLabels(raw, lines);
    failures.push(...issues.map((issue) => `${labelName}: ${issue}`));
    records.push(...raw);
    if (issues.length === 0)
      labels.push(...lines.filter((line) => line.trim() !== '').map(toLabel));
  }
  if (failures.length > 0) return fail(failures);
  const pre = {
    stream: JSON.parse(read('ratchet-tickets-300.pre.json')),
    frozen: JSON.parse(read('frozen-30.pre.json')),
  };
  let release: Release;
  try {
    release = applyRelabel(pre, labels, records);
  } catch (error) {
    return fail([error instanceof Error ? error.message : String(error)]);
  }
  mkdirSync(out, { recursive: true });
  writeJson(join(out, 'ratchet-tickets-300.json'), release.stream);
  writeJson(join(out, 'frozen-30.json'), release.frozen);
  writeJson(join(out, 'relabel-log.json'), release.log);
  console.log(JSON.stringify(releaseSummary(release), null, 2));
  return 0;
}

function fail(failures: readonly string[]): number {
  for (const failure of failures) console.log(`FAIL ${failure}`);
  return 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.log(`FAIL apply-relabel: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
