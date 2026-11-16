import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_KEY, APP_ID, PROJECT_ID } from '../../apps/web/src/platform/firebase-config.ts';
import { cleanTicket, ticketText } from '../../packages/router/src/prompts/clean.ts';
import {
  CATEGORIES,
  FIELDS,
  STORE,
  type TriageAnswer,
  URGENCY_V2,
} from '../../packages/router/src/prompts/taxonomy.ts';
import { devTokenFor } from '../lib/appcheck-tokens.ts';
import { assembleRaw } from './assemble.ts';
import { type Messiness, SEED, type Spec, smokeSpec } from './specs.ts';

// The controlled-gold ticket generator (D-29), ported from spike 001's gen-tickets.mjs. Each spec
// fixes the gold label; gemini-3.8-flash (thinking LOW) only writes a subject and body that embed
// the gold values, through the AI Logic REST endpoint with an App Check token exchanged from this
// machine's debug token. The debug token and every exchanged token stay in memory: nothing here
// prints a token, a request header or a URL holding the key, and error text is redacted first.
//
//   node scripts/dataset/gen-tickets.ts --smoke --work <dir>

export const MODEL = 'gemini-3.8-flash';
// The restricted browser key accepts only its listed referrers; 127.0.0.1 is refused (D-21).
const REFERER = 'http://localhost/';
const EXCHANGE_URL = `https://firebaseappcheck.googleapis.com/v1/projects/${PROJECT_ID}/apps/${APP_ID}:exchangeDebugToken?key=${API_KEY}`;
const GENERATE_URL = `https://firebasevertexai.googleapis.com/v1beta/projects/${PROJECT_ID}/models/${MODEL}:generateContent`;
// The first attempt plus 3 strict retries.
const ATTEMPTS = 4;
const SEND_TRIES = 5;
const AUTH_STOP = 3;
const AUTH_STATUSES = new Set([401, 402, 403]);
const ORDER_TOKEN = /\bORD-\d+/gi;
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
type Generated = { draft: Draft } | { error: string };

class HttpError extends Error {}
class SetupError extends Error {}

const run = { verbose: false, stopping: false, authFailures: 0, modelVersions: new Set<string>() };
let appCheck = { token: '', expires: 0 };

// --- the spend guard, the stop rules and the relabel batches (RED stubs, plan 02-01 Task 3) ---

export function usageUsd(_usage: Usage): number {
  return -1;
}

export function projectedUsd(_spentUsd: number, _done: number, _total: number): number {
  return -1;
}

export function spendStopLine(_spentUsd: number, _done: number, _total: number): string | null {
  return null;
}

export function authFailuresAfter(_count: number, _status: number): number {
  return 0;
}

export function relabelBatches<T extends { id: string; text: string }>(
  _entries: readonly T[],
): [T[], T[]] {
  return [[], []];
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

// --- requests ---

// One POST with the run's retry rules: 429, 5xx and network errors back off 1 s × 2^try for 5
// tries; 401, 402 and 403 drop the App Check token and count toward the stop at 3 in a row; any
// other status throws with at most 200 redacted characters of the body. null: gave up.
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
    if (res.ok) {
      run.authFailures = 0;
      return res;
    }
    if (AUTH_STATUSES.has(res.status)) {
      await res.body?.cancel();
      run.authFailures += 1;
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

// An App Check token from the exchange, reused until 60 s before it expires; '' when the exchange
// is unavailable. The debug token is read per exchange and never stored.
async function appCheckToken(): Promise<string> {
  if (appCheck.token && Date.now() < appCheck.expires - 60_000) return appCheck.token;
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
  noteUsage(data);
  return parseDraft(data, withEarlier);
}

function noteUsage(data: Record<string, unknown>): void {
  const version = typeof data.modelVersion === 'string' ? data.modelVersion : 'unreported';
  run.modelVersions.add(version);
  const usage = (isRecord(data.usageMetadata) ? data.usageMetadata : {}) as Usage;
  if (run.verbose) {
    console.log(
      `model ${version} usage prompt=${usage.promptTokenCount ?? 0} output=${usage.candidatesTokenCount ?? 0} thoughts=${usage.thoughtsTokenCount ?? 0}`,
    );
  }
}

function parseDraft(data: Record<string, unknown>, withEarlier: boolean): Generated {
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

// --- the smoke ticket ---

// The raw body for a spec: the model's latest message, wrapped in the spec's messy shape.
function rawBody(spec: Spec, draft: Draft): string {
  const kind = spec.messiness[0] ?? null;
  return assembleRaw({
    body: draft.body,
    earlier: draft.earlier,
    kind,
    customerName: spec.customer_name,
    long:
      spec.targetChars === null
        ? undefined
        : { subject: draft.subject, targetChars: spec.targetChars, seed: SEED + spec.index },
  });
}

// Every non-empty gold value verbatim in the cleaned text, and no other order ID there.
function smokeReasons(spec: Spec, subject: string, raw: string): string[] {
  const cleaned = cleanTicket(ticketText(subject, raw));
  const reasons = FIELDS.filter((field) => spec[field] && !cleaned.includes(spec[field])).map(
    (field) => `missing:${field}`,
  );
  for (const token of new Set(cleaned.match(ORDER_TOKEN) ?? [])) {
    if (token !== spec.order_id) reasons.push(`stray_order:${token}`);
  }
  return reasons;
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

async function smoke(work: string): Promise<number> {
  run.verbose = true;
  const spec = smokeSpec();
  let reasons: string[] = ['bad_response:none'];
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const result = await generate(spec, attempt > 0, null);
    if ('error' in result) {
      reasons = [result.error];
      continue;
    }
    const raw = rawBody(spec, result.draft);
    reasons = smokeReasons(spec, result.draft.subject, raw);
    if (reasons.length === 0) {
      const ticket = {
        id: spec.id,
        subject: result.draft.subject,
        body: raw,
        latest: result.draft.body,
        earlier: result.draft.earlier,
        spec,
        gold: goldOf(spec),
        adjusted: [],
        attempts: attempt + 1,
        state: 'valid',
      };
      writeFileSync(join(work, 'generated.jsonl'), `${JSON.stringify(ticket)}\n`);
      console.log('generated 1/1 valid');
      return 0;
    }
  }
  writeFileSync(join(work, 'generated.jsonl'), '');
  console.log(`generated 1/1 invalid: ${reasons.join(', ')}`);
  return 1;
}

// --- the CLI ---

function parseArgs(argv: readonly string[]): { work: string } | null {
  const workAt = argv.indexOf('--work');
  const work = workAt === -1 ? undefined : argv[workAt + 1];
  if (!argv.includes('--smoke') || !work || argv.length !== 3) return null;
  return { work };
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    console.log('usage: node scripts/dataset/gen-tickets.ts --smoke --work <dir>');
    return 1;
  }
  mkdirSync(args.work, { recursive: true });
  return smoke(args.work);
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
