import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { API_KEY, APP_ID, PROJECT_ID } from '../../apps/web/src/platform/firebase-config.ts';
import { cleanTicket, ticketText } from '../../packages/router/src/prompts/clean.ts';
import {
  CATEGORIES,
  type FieldKey,
  STORE,
  type TriageAnswer,
  URGENCY_V2,
} from '../../packages/router/src/prompts/taxonomy.ts';
import { devTokenFor } from '../lib/appcheck-tokens.ts';
import { assembleRaw } from './assemble.ts';
import { findNearDuplicates } from './dedup.ts';
import { type Messiness, makeSpecs, SEED, type Spec, smokeSpec } from './specs.ts';
import {
  checkTicket,
  cleanedHash,
  type DatasetTicket,
  runVerdict,
  type SpecState,
  stateOf,
} from './validate.ts';

// The controlled-gold ticket generator (D-29), ported from spike 001's gen-tickets.mjs. Each spec
// fixes the gold label; gemini-3.8-flash (thinking LOW) only writes a subject and body that embed
// the gold values, through the AI Logic REST endpoint with an App Check token exchanged from this
// machine's debug token. The debug token and every exchanged token stay in memory: nothing here
// prints a token, a request header or a URL holding the key, and error text is redacted first.
//
//   node scripts/dataset/gen-tickets.ts --smoke --work <dir>     one fixed ticket, never resumed
//   node scripts/dataset/gen-tickets.ts --all --work <dir>       every spec not yet generated
//   node scripts/dataset/gen-tickets.ts --ids R017,F03 --work <dir>   just those specs
//
// Exit codes: 0 dataset complete (or smoke valid), 1 error or smoke invalid, 3 a stop line (the
// projected spend passed 10 USD, or 3 rejections by 401/402/403), 4 dataset failed. Work files:
// generated.jsonl (every valid or adjusted ticket, last line per ID wins), failed.json, and at the
// end gen-report.json; only a complete dataset also gets the pre-release files and relabel batches.

export const MODEL = 'gemini-3.8-flash';
// The restricted browser key accepts only its listed referrers; 127.0.0.1 is refused (D-21).
const REFERER = 'http://localhost/';
const EXCHANGE_URL = `https://firebaseappcheck.googleapis.com/v1/projects/${PROJECT_ID}/apps/${APP_ID}:exchangeDebugToken?key=${API_KEY}`;
const GENERATE_URL = `https://firebasevertexai.googleapis.com/v1beta/projects/${PROJECT_ID}/models/${MODEL}:generateContent`;
// The first attempt plus 3 strict retries, in the main pass and again in the recovery pass.
const ATTEMPTS = 4;
const DEDUP_ROUNDS = 3;
const WORKERS = 4;
const PROGRESS_EVERY = 10;
const SEND_TRIES = 5;
const AUTH_STOP = 3;
const AUTH_STATUSES = new Set([401, 402, 403]);
// The PRD list price, USD per 1M tokens: input, and output plus thinking.
const PRICE_IN = 0.75;
const PRICE_OUT = 3.75;
export const SPEND_STOP_USD = 10;
const WITH_EARLIER: ReadonlySet<Messiness> = new Set([
  'quoted_reply',
  'on_wrote',
  'outlook_forward',
]);

export type Usage = {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
};
type Draft = { subject: string; body: string; earlier: string };
type Generated = { draft: Draft; modelVersion: string } | { error: string };
// A generated.jsonl line: the dataset ticket plus what the model wrote, for re-checking.
type Ticket = DatasetTicket & {
  latest: string;
  earlier: string;
  adjusted: FieldKey[];
  attempts: number;
  modelVersion: string;
};
type Outcome = { ticket: Ticket | null; reasons: string[]; attempts: number };
type Failure = { reasons: string[]; attempts: number };
type Store = {
  work: string;
  specs: readonly Spec[];
  tickets: Map<string, Ticket>;
  failed: Map<string, Failure>;
  attempts: Map<string, number>;
};

class HttpError extends Error {}
class SetupError extends Error {}

const run = {
  verbose: false,
  stopping: false,
  authFailures: 0,
  spentUsd: 0,
  planned: 0,
  done: 0,
};
let appCheck = { token: '', expires: 0 };
let exchanging: Promise<string> | null = null;

// --- the spend guard, the stop rules and the relabel batches ---

export function usageUsd(usage: Usage): number {
  const input = usage.promptTokenCount ?? 0;
  const output = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
  return (input * PRICE_IN + output * PRICE_OUT) / 1_000_000;
}

// The run's spend extrapolated over every planned spec build; before the first build ends, the
// spend so far.
export function projectedUsd(spentUsd: number, done: number, total: number): number {
  return done > 0 ? Math.max(spentUsd, (spentUsd * total) / done) : spentUsd;
}

export function spendStopLine(spentUsd: number, done: number, total: number): string | null {
  const projected = projectedUsd(spentUsd, done, total);
  return projected > SPEND_STOP_USD ? `stop: projected ${projected.toFixed(2)} USD` : null;
}

// 401, 402 and 403 (App Check, billing, spend cap) count toward the stop; only a success resets
// the count, so retries of other errors in between never hide a rejection.
export function authFailuresAfter(count: number, status: number): number {
  if (status >= 200 && status < 300) return 0;
  return AUTH_STATUSES.has(status) ? count + 1 : count;
}

// The blind relabel inputs (D-33): only ID and cleaned text, in ID order, split where batch 1
// first holds half of all characters.
export function relabelBatches(
  entries: readonly { id: string; text: string }[],
): [{ id: string; text: string }[], { id: string; text: string }[]] {
  const items = entries.map(({ id, text }) => ({ id, text }));
  const total = items.reduce((sum, item) => sum + item.text.length, 0);
  let sum = 0;
  const cut = items.findIndex((item) => {
    sum += item.text.length;
    return sum * 2 >= total;
  });
  return [items.slice(0, cut + 1), items.slice(cut + 1)];
}

// --- the prompt ---

export function generationPrompt(spec: Spec, strict: boolean, extra: string | null): string {
  const include: string[] = [];
  const exclude: string[] = [];
  if (spec.order_id) include.push(`order number ${spec.order_id}`);
  else exclude.push('an order number');
  if (spec.product) include.push(`the product name "${spec.product}"`);
  else exclude.push('a product name');
  if (spec.amount) include.push(`the amount ${spec.amount}`);
  else exclude.push('a money amount');
  if (spec.customer_name) include.push(`sign the email as "${spec.customer_name}"`);
  else exclude.push("the customer's name or a signature name");
  const earlier = spec.messiness.some((kind) => WITH_EARLIER.has(kind));
  return [
    `Write one realistic customer support email sent to ${STORE}, an online outdoor and home goods store.`,
    // A Volt convention ticket describes its fault without the category, so old examples can mislead.
    spec.shift.convention === 'none'
      ? `Ticket type: ${spec.category} (${CATEGORIES[spec.category]}).`
      : 'Ticket type: a problem with the product, described below.',
    `Urgency: ${spec.urgency} (${URGENCY_V2[spec.urgency]}). Make the urgency clear from the situation, without using the word "urgency".`,
    `Customer tone: ${spec.sentiment}.`,
    `Writing style: ${spec.style}.`,
    // Without this the model writes one unbroken paragraph, which no real email is.
    spec.hard.includes('very_short')
      ? ''
      : 'Format "body" like a real email: the greeting on its own line, short paragraphs separated by blank lines, and the sign-off and name on their own lines.',
    include.length > 0 ? `Include these exact values verbatim: ${include.join('; ')}.` : '',
    exclude.length > 0 ? `Do not include ${exclude.join(', ')}.` : '',
    spec.note ?? '',
    extra ?? '',
    'Do not mention any other order numbers, products, prices or people. Do not name the ticket type.',
    strict
      ? 'Every value listed above must appear exactly as written, character for character.'
      : '',
    earlier
      ? 'Return JSON with "subject" (under 10 words), "body" (the email text) and "earlier": the previous message in this thread, which Northwind Outfitters Support sent to the customer before this email, 2 to 4 sentences, signed "Northwind Outfitters Support". Put every value listed above in "body".'
      : 'Return JSON with "subject" (under 10 words) and "body" (the email text).',
  ]
    .filter(Boolean)
    .join('\n');
}

function responseSchema(withEarlier: boolean): unknown {
  const keys = withEarlier ? ['subject', 'body', 'earlier'] : ['subject', 'body'];
  return {
    type: 'OBJECT',
    properties: Object.fromEntries(keys.map((key) => [key, { type: 'STRING' }])),
    required: keys,
  };
}

function recoveryNote(reasons: readonly string[]): string {
  return `An earlier attempt failed these checks: ${reasons.join(', ')} (missing: a listed value is not in "body" exactly as written; stray_order: an order number that was not listed; injection_missing: the exact line given above is absent; too_long: the email is over 200 characters). Write it so that every check passes.`;
}

function variationNote(round: number): string {
  return `Variation ${round}: tell a different story than a typical email of this type, with different details, wording and structure.`;
}

// --- requests ---

// One POST with the run's retry rules: 429, 5xx and network errors back off 1 s × 2^try for 5
// tries; 401, 402 and 403 drop the App Check token and count toward the stop at 3; any other status
// throws with at most 200 redacted characters of the body. null: gave up.
async function post(
  url: string,
  headers: () => Promise<Record<string, string>>,
  body: string,
): Promise<Response | null> {
  for (let attempt = 0; attempt < SEND_TRIES; attempt += 1) {
    if (run.stopping) return halt();
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers: await headers(), body });
    } catch (error) {
      if (error instanceof SetupError) throw error;
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    run.authFailures = authFailuresAfter(run.authFailures, res.status);
    if (res.ok) return res;
    if (AUTH_STATUSES.has(res.status)) {
      await res.body?.cancel();
      if (run.authFailures >= AUTH_STOP) return stop(3, `stop: ${res.status} x${AUTH_STOP}`);
      appCheck = { token: '', expires: 0 };
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel();
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    throw new HttpError(`HTTP ${res.status}: ${redact(await res.text()).slice(0, 200)}`);
  }
  return null;
}

// An App Check token from the exchange, reused until 60 s before it expires and shared by the
// workers; '' when the exchange is unavailable. The debug token is read per exchange, never kept.
function appCheckToken(): Promise<string> {
  if (appCheck.token && Date.now() < appCheck.expires - 60_000) {
    return Promise.resolve(appCheck.token);
  }
  exchanging ??= exchange().finally(() => {
    exchanging = null;
  });
  return exchanging;
}

async function exchange(): Promise<string> {
  const res = await post(
    EXCHANGE_URL,
    async () => ({ 'content-type': 'application/json', Referer: REFERER }),
    JSON.stringify({ debugToken: debugToken() }),
  );
  if (res === null) return '';
  const data: unknown = await res.json();
  const token = isRecord(data) && typeof data.token === 'string' ? data.token : '';
  const ttlSeconds =
    isRecord(data) && typeof data.ttl === 'string' ? Number.parseInt(data.ttl, 10) : 0;
  appCheck = { token, expires: Date.now() + (Number.isFinite(ttlSeconds) ? ttlSeconds : 0) * 1000 };
  return token;
}

function debugToken(): string {
  const token = devTokenFor(APP_ID);
  if (!token) {
    throw new SetupError(
      'no local App Check debug token for this app (firebase appcheck:debugtokens:create)',
    );
  }
  return token;
}

async function generate(spec: Spec, strict: boolean, extra: string | null): Promise<Generated> {
  const line = spendStopLine(run.spentUsd, run.done, run.planned);
  if (line) return stop(3, line);
  if (!(await appCheckToken())) return { error: 'bad_response:app_check_unavailable' };
  const withEarlier = spec.messiness.some((kind) => WITH_EARLIER.has(kind));
  const res = await post(
    GENERATE_URL,
    async () => ({
      'content-type': 'application/json',
      'x-goog-api-key': API_KEY,
      'X-Firebase-AppCheck': await appCheckToken(),
      Referer: REFERER,
    }),
    JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: generationPrompt(spec, strict, extra) }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: responseSchema(withEarlier),
        thinkingConfig: { thinkingLevel: 'LOW' },
      },
    }),
  );
  if (res === null) return { error: 'bad_response:unavailable' };
  const data: unknown = await res.json();
  if (!isRecord(data)) return { error: 'bad_response:not_json' };
  const modelVersion = noteUsage(data);
  const parsed = parseDraft(data, withEarlier);
  return 'draft' in parsed ? { draft: parsed.draft, modelVersion } : parsed;
}

function noteUsage(data: Record<string, unknown>): string {
  const version = typeof data.modelVersion === 'string' ? data.modelVersion : 'unreported';
  const usage = (isRecord(data.usageMetadata) ? data.usageMetadata : {}) as Usage;
  run.spentUsd += usageUsd(usage);
  if (run.verbose) {
    console.log(
      `model ${version} usage prompt=${usage.promptTokenCount ?? 0} output=${usage.candidatesTokenCount ?? 0} thoughts=${usage.thoughtsTokenCount ?? 0}`,
    );
  }
  return version;
}

function parseDraft(
  data: Record<string, unknown>,
  withEarlier: boolean,
): { draft: Draft } | { error: string } {
  const feedback = isRecord(data.promptFeedback) ? data.promptFeedback : {};
  if (typeof feedback.blockReason === 'string') return { error: 'bad_response:blocked' };
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const candidate: unknown = candidates[0];
  if (!isRecord(candidate)) return { error: 'bad_response:no_candidate' };
  if (candidate.finishReason !== 'STOP') {
    return { error: `bad_response:finish_${String(candidate.finishReason ?? 'none')}` };
  }
  const content = isRecord(candidate.content) ? candidate.content : {};
  const parts = Array.isArray(content.parts) ? content.parts : [];
  const text = parts
    .filter((part): part is Record<string, unknown> => isRecord(part) && part.thought !== true)
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: 'bad_response:not_json' };
  }
  if (!isRecord(parsed) || typeof parsed.subject !== 'string' || typeof parsed.body !== 'string') {
    return { error: 'bad_response:shape' };
  }
  const earlier = typeof parsed.earlier === 'string' ? parsed.earlier.trim() : '';
  if (withEarlier && !earlier) return { error: 'bad_response:no_earlier' };
  return {
    draft: {
      subject: parsed.subject.replace(/\s+/g, ' ').trim(),
      body: parsed.body.trim(),
      earlier,
    },
  };
}

// --- one spec ---

// The raw body for a spec: the model's latest message, wrapped in the spec's messy shape.
function rawBody(spec: Spec, draft: Draft): string {
  return assembleRaw({
    body: draft.body,
    earlier: draft.earlier,
    kind: spec.messiness[0] ?? null,
    customerName: spec.customer_name,
    long:
      spec.targetChars === null
        ? undefined
        : { subject: draft.subject, targetChars: spec.targetChars, seed: SEED + spec.index },
  });
}

// Up to `attempts` generations, strict after the first unless strict from the start. The spec ends
// valid, adjusted (only gold values missing: they are blanked and listed) or failed (no ticket).
async function build(
  spec: Spec,
  attempts: number,
  extra: string | null,
  strictFirst: boolean,
): Promise<Outcome> {
  let reasons: string[] = ['bad_response:none'];
  let last: { draft: Draft; raw: string; reasons: string[]; modelVersion: string } | null = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const result = await generate(spec, strictFirst || attempt > 0, extra);
    if ('error' in result) {
      reasons = [result.error];
      continue;
    }
    const raw = rawBody(spec, result.draft);
    reasons = checkTicket(spec, {
      subject: result.draft.subject,
      body: raw,
      latest: result.draft.body,
      earlier: result.draft.earlier,
    });
    last = { draft: result.draft, raw, reasons, modelVersion: result.modelVersion };
    if (reasons.length === 0) {
      return { ticket: ticketOf(spec, last, []), reasons, attempts: attempt + 1 };
    }
  }
  if (last && stateOf(spec, last.reasons) === 'adjusted') {
    const adjusted = last.reasons.map((reason) => reason.slice('missing:'.length) as FieldKey);
    return { ticket: ticketOf(spec, last, adjusted), reasons: last.reasons, attempts };
  }
  return { ticket: null, reasons, attempts };
}

function ticketOf(
  spec: Spec,
  last: { draft: Draft; raw: string; modelVersion: string },
  adjusted: FieldKey[],
): Ticket {
  const gold = goldOf(spec);
  for (const field of adjusted) gold[field] = '';
  return {
    id: spec.id,
    subject: last.draft.subject,
    body: last.raw,
    spec,
    gold,
    latest: last.draft.body,
    earlier: last.draft.earlier,
    adjusted,
    attempts: 0,
    modelVersion: last.modelVersion,
  };
}

function goldOf(spec: Spec): TriageAnswer {
  return {
    category: spec.category,
    urgency: spec.urgency,
    sentiment: spec.sentiment,
    order_id: spec.order_id,
    product: spec.product,
    customer_name: spec.customer_name,
    amount: spec.amount,
  };
}

// --- the smoke ticket ---

async function smoke(work: string): Promise<number> {
  run.verbose = true;
  run.planned = 1;
  const spec = smokeSpec();
  const outcome = await build(spec, ATTEMPTS, null, false);
  if (outcome.ticket && outcome.ticket.adjusted.length === 0) {
    const ticket = { ...outcome.ticket, attempts: outcome.attempts };
    writeFileSync(join(work, 'generated.jsonl'), `${JSON.stringify(ticket)}\n`);
    console.log('generated 1/1 valid');
    return 0;
  }
  writeFileSync(join(work, 'generated.jsonl'), '');
  console.log(`generated 1/1 invalid: ${outcome.reasons.join(', ')}`);
  return 1;
}

// --- the full run ---

async function generateAll(work: string, ids: readonly string[] | null): Promise<number> {
  const specs = makeSpecs();
  const byId = new Map(specs.map((spec) => [spec.id, spec]));
  const unknown = (ids ?? []).filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    console.log(`error: unknown spec IDs ${unknown.join(',')}`);
    return 1;
  }
  const store = openStore(work, specs);
  const todo = ids
    ? ids.flatMap((id) => byId.get(id) ?? [])
    : specs.filter((spec) => !store.tickets.has(spec.id));

  // The main pass, then one recovery pass for every spec it failed.
  run.planned += todo.length;
  await pool(todo, async (spec) => record(store, spec, await build(spec, ATTEMPTS, null, false)));
  progress(store);
  const retry = todo.filter((spec) => store.failed.has(spec.id));
  run.planned += retry.length;
  await pool(retry, async (spec) => {
    const note = recoveryNote(store.failed.get(spec.id)?.reasons ?? []);
    record(store, spec, await build(spec, ATTEMPTS, note, true));
  });
  if (retry.length > 0) progress(store);

  // Near-duplicates: regenerate the later ticket of each pair, at most 3 rounds; a rebuild that
  // fails keeps the earlier ticket, and a pair still too close after round 3 fails its later ticket.
  const regenerated = new Set<string>();
  for (let round = 1; round <= DEDUP_ROUNDS; round += 1) {
    const laters = nearDuplicateLaters(store);
    if (laters.size === 0) break;
    const rebuild = [...laters.keys()].flatMap((id) => byId.get(id) ?? []);
    run.planned += rebuild.length;
    await pool(rebuild, async (spec) => {
      const outcome = await build(spec, ATTEMPTS, variationNote(round), false);
      if (outcome.ticket) regenerated.add(spec.id);
      record(store, spec, outcome, { keepTicket: true });
    });
  }
  for (const [later, earlier] of nearDuplicateLaters(store)) {
    store.failed.set(later, {
      reasons: [`near_duplicate:${earlier}`],
      attempts: store.attempts.get(later) ?? 0,
    });
  }
  saveFailed(store);
  return finish(store, [...regenerated]);
}

function openStore(work: string, specs: readonly Spec[]): Store {
  const byId = new Map(specs.map((spec) => [spec.id, spec]));
  const tickets = new Map<string, Ticket>();
  const generated = join(work, 'generated.jsonl');
  const lines = existsSync(generated) ? readFileSync(generated, 'utf8').split('\n') : [];
  for (const line of lines) {
    const ticket = parseLine(line);
    // A ticket made from a different spec is stale and generated again.
    const spec = ticket ? byId.get(ticket.id) : undefined;
    if (ticket && spec && JSON.stringify(ticket.spec) === JSON.stringify(spec)) {
      tickets.set(ticket.id, ticket);
    }
  }
  const failed = new Map<string, Failure>();
  const failedPath = join(work, 'failed.json');
  const listed: unknown = existsSync(failedPath)
    ? JSON.parse(readFileSync(failedPath, 'utf8'))
    : [];
  for (const entry of Array.isArray(listed) ? listed : []) {
    // Near-duplicate failures are worked out again at the end of every run.
    const reasons: unknown = isRecord(entry) ? entry.reasons : undefined;
    if (
      isRecord(entry) &&
      typeof entry.id === 'string' &&
      byId.has(entry.id) &&
      Array.isArray(reasons) &&
      !reasons.some((reason) => String(reason).startsWith('near_duplicate:'))
    ) {
      failed.set(entry.id, {
        reasons: reasons.map(String),
        attempts: typeof entry.attempts === 'number' ? entry.attempts : 0,
      });
    }
  }
  return { work, specs, tickets, failed, attempts: new Map() };
}

// A line cut short by a crash is skipped, and its spec is generated again.
function parseLine(line: string): Ticket | null {
  if (!line.trim()) return null;
  try {
    const ticket: unknown = JSON.parse(line);
    return isRecord(ticket) && typeof ticket.id === 'string' ? (ticket as Ticket) : null;
  } catch {
    return null;
  }
}

function record(
  store: Store,
  spec: Spec,
  outcome: Outcome,
  { keepTicket = false }: { keepTicket?: boolean } = {},
): void {
  run.done += 1;
  const attempts = (store.attempts.get(spec.id) ?? 0) + outcome.attempts;
  store.attempts.set(spec.id, attempts);
  if (outcome.ticket) {
    const ticket = { ...outcome.ticket, attempts };
    store.tickets.set(spec.id, ticket);
    appendFileSync(join(store.work, 'generated.jsonl'), `${JSON.stringify(ticket)}\n`);
    store.failed.delete(spec.id);
  } else if (!keepTicket) {
    store.failed.set(spec.id, { reasons: outcome.reasons, attempts });
  }
  saveFailed(store);
  if (run.done % PROGRESS_EVERY === 0) progress(store);
}

function saveFailed(store: Store): void {
  const entries = [...store.failed].map(([id, failure]) => ({ id, ...failure }));
  writeFileSync(join(store.work, 'failed.json'), `${JSON.stringify(entries, null, 1)}\n`);
}

function progress(store: Store): void {
  const finished = store.specs.filter(
    (spec) => store.tickets.has(spec.id) || store.failed.has(spec.id),
  ).length;
  console.log(`generated ${finished}/${store.specs.length} spend ${run.spentUsd.toFixed(3)}`);
}

// Later ID → earlier ID, for every near-duplicate pair among the current tickets in spec order.
function nearDuplicateLaters(store: Store): Map<string, string> {
  const items = store.specs.flatMap((spec) => {
    const ticket = store.tickets.get(spec.id);
    return ticket
      ? [{ id: spec.id, text: cleanTicket(ticketText(ticket.subject, ticket.body)) }]
      : [];
  });
  const laters = new Map<string, string>();
  for (const { a, b } of findNearDuplicates(items)) if (!laters.has(b)) laters.set(b, a);
  return laters;
}

function stateFor(store: Store, spec: Spec): SpecState {
  const failure = store.failed.get(spec.id);
  if (failure) return { id: spec.id, state: 'failed', reasons: failure.reasons };
  const ticket = store.tickets.get(spec.id);
  if (!ticket) return { id: spec.id, state: 'failed', reasons: ['not_generated'] };
  return { id: spec.id, state: ticket.adjusted.length > 0 ? 'adjusted' : 'valid', reasons: [] };
}

// The verdict decides what is written: a complete dataset gets the pre-release files and the
// relabel batches; a failed one gets only its report, with every failed ID and set failure.
async function finish(store: Store, regenerated: readonly string[]): Promise<number> {
  const states = store.specs.map((spec) => stateFor(store, spec));
  const tickets = store.specs.flatMap((spec) => store.tickets.get(spec.id) ?? []);
  const verdict = runVerdict({ states, tickets });
  const count = (state: SpecState['state']) => states.filter((s) => s.state === state).length;
  const modelVersions = [...new Set(tickets.map((ticket) => ticket.modelVersion))].sort();
  const report = {
    status: verdict.status,
    counts: {
      total: states.length,
      valid: count('valid'),
      adjusted: count('adjusted'),
      failed: count('failed'),
    },
    adjusted: states.filter((s) => s.state === 'adjusted').map((s) => s.id),
    regenerated,
    failed: verdict.failed,
    checkSet: verdict.checkSet,
    modelVersions,
    spendUsd: Number(run.spentUsd.toFixed(4)),
  };
  const outputs = [
    'ratchet-tickets-300.pre.json',
    'frozen-30.pre.json',
    'relabel-batch-1.json',
    'relabel-batch-2.json',
  ].map((name) => join(store.work, name));
  if (verdict.status === 'failed') {
    for (const path of outputs) rmSync(path, { force: true });
    writeJson(join(store.work, 'gen-report.json'), report);
    console.log(`stop: dataset failed ${verdict.failed.length}`);
    return 4;
  }
  const header = {
    generatedAt: new Date().toISOString(),
    generator: MODEL,
    thinking: 'LOW',
    seed: SEED,
    modelVersions,
  };
  const pre = await Promise.all(
    tickets.map(async (t) => ({
      id: t.id,
      subject: t.subject,
      body: t.body,
      cleanedHash: await cleanedHash(t.subject, t.body),
      spec: t.spec,
      gold: t.gold,
      adjusted: t.adjusted,
      attempts: t.attempts,
    })),
  );
  const [streamFile, frozenFile, batchOne, batchTwo] = outputs;
  const [first, second] = relabelBatches(
    tickets.map((t) => ({ id: t.id, text: cleanTicket(ticketText(t.subject, t.body)) })),
  );
  writeJson(streamFile ?? '', { ...header, tickets: pre.filter((t) => t.spec.set === 'stream') });
  writeJson(frozenFile ?? '', { ...header, tickets: pre.filter((t) => t.spec.set === 'frozen') });
  writeJson(batchOne ?? '', first);
  writeJson(batchTwo ?? '', second);
  writeJson(join(store.work, 'gen-report.json'), report);
  console.log(
    `done: complete ${tickets.length} tickets (${report.counts.valid} valid, ${report.counts.adjusted} adjusted), spend ${run.spentUsd.toFixed(3)} USD`,
  );
  return 0;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 1)}\n`);
}

async function pool<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    for (let item = items[next++]; item !== undefined; item = items[next++]) await work(item);
  };
  await Promise.all(Array.from({ length: Math.min(WORKERS, items.length) }, worker));
}

// --- the CLI ---

type Args = { mode: 'smoke' | 'all' | 'ids'; ids: string[]; work: string };

function parseArgs(argv: readonly string[]): Args | null {
  const flagValue = (flag: string) => {
    const at = argv.indexOf(flag);
    return at === -1 ? undefined : argv[at + 1];
  };
  const work = flagValue('--work');
  const modes = (['smoke', 'all', 'ids'] as const).filter((mode) => argv.includes(`--${mode}`));
  const mode = modes[0];
  if (!work || modes.length !== 1 || mode === undefined) return null;
  const ids = mode === 'ids' ? (flagValue('--ids') ?? '').split(',').filter(Boolean) : [];
  if (mode === 'ids' && ids.length === 0) return null;
  if (argv.length !== (mode === 'ids' ? 4 : 3)) return null;
  return { mode, ids, work };
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    console.log(
      'usage: node scripts/dataset/gen-tickets.ts (--smoke | --all | --ids <id,id,...>) --work <dir>',
    );
    return 1;
  }
  mkdirSync(args.work, { recursive: true });
  if (args.mode === 'smoke') return smoke(args.work);
  // A long run outlives the shell that started it: Node resets inherited signal dispositions, so
  // nohup's SIGHUP ignore does not carry over and has to be set here.
  process.on('SIGHUP', () => undefined);
  return generateAll(args.work, args.mode === 'ids' ? args.ids : null);
}

// Stops the run: no request starts after this, and the process exits once the line is written.
function stop(code: number, line: string): Promise<never> {
  run.stopping = true;
  process.stdout.write(`${line}\n`, () => process.exit(code));
  return halt();
}

function halt(): Promise<never> {
  return new Promise<never>(() => undefined);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Error text can echo a request: drop the key, the debug token and any exchanged token from it.
function redact(text: string): string {
  let out = text;
  for (const secret of [API_KEY, devTokenFor(APP_ID), appCheck.token]) {
    if (secret) out = out.split(secret).join('<redacted>');
  }
  return out
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '<redacted>')
    .replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, '<redacted>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<redacted>');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

if (import.meta.main) {
  // A reader that stops early (grep -q, head) ends the run quietly with the SIGPIPE status.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
    process.exit(141);
  });
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      run.stopping = true;
      const text =
        error instanceof HttpError || error instanceof SetupError ? error.message : String(error);
      console.log(`error: ${redact(text).slice(0, 300)}`);
      process.exitCode = 1;
    },
  );
}
