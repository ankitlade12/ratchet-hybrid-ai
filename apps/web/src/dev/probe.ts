// D-21's live probes (dev only). vite dev serves this through /dev/probe.html?autorun=1, and no build
// lists that page as an input. Probe 1 sends the real cloud triage prompt to gemini-3.8-flash with
// responseJsonSchema (branch A) and, only if a call fails, with responseSchema plus propertyOrdering
// (branch B), timing each stream and reading finishReason and usage from its last chunk (the
// aggregated response drops usage). Probe 2 captures four real failures as CapturedError. Everything
// is put to .recordings/probe/d21-results.json through the dev results writer.
import {
  buildCloudTriagePrompt,
  CATEGORY_KEYS,
  type CapturedError,
  cleanTicket,
  nonceOf,
  SYSTEM_PROMPT_TRIAGE,
  TRIAGE_KEYS,
  TRIAGE_SCHEMA,
  ticketText,
} from '@ratchet/router';
import {
  type GenerationConfig,
  type GenerativeModel,
  GoogleAIBackend,
  getAI,
  getGenerativeModel,
  InferenceMode,
  Schema,
  ThinkingLevel,
} from 'firebase/ai';
import { type FirebaseApp, initializeApp } from 'firebase/app';
import { getFirebase } from '../platform/firebase.ts';
import { firebaseConfig } from '../platform/firebase-config.ts';

const MODEL_ID = 'gemini-3.8-flash';
const CATEGORY_DONE = /"category"\s*:\s*"([a-z_]+)"/;
const CATEGORY_FIRST = /^\s*\{\s*"category"\s*:/;

type SpikeTicket = { id: string; subject: string; body: string };
type Usage = {
  promptTokenCount: number | null;
  candidatesTokenCount: number | null;
  thoughtsTokenCount: number | null;
  totalTokenCount: number | null;
};
type CallResult = {
  ticketId: string;
  pass: boolean;
  ok: boolean;
  firstChunkMs: number | null;
  categoryMs: number | null;
  doneMs: number;
  startsWithCategory: boolean;
  categoryFirst: boolean;
  keysInOrder: boolean;
  chunks: number;
  chars: number;
  finishReason: string | null;
  inferenceSource: string | null;
  usage: Usage | null;
  error: CapturedError | null;
};
type BranchResult = { branch: string; pass: boolean; calls: CallResult[] };
type Target = { id: string; prompt: string };

const logLines: string[] = [];
function log(line: string): void {
  logLines.push(line);
  const element = document.getElementById('log');
  if (element) element.textContent = logLines.join('\n');
}

// Name, code, status and message only. Values that could be keys or tokens are redacted: key=
// parameters, API keys, JWTs and UUID-shaped strings (the shape of an App Check debug token).
function captureError(error: unknown): CapturedError {
  const shape = (error ?? {}) as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
    customErrorData?: { status?: unknown };
  };
  const captured: CapturedError = {
    tier: 'cloud',
    name: typeof shape.name === 'string' && shape.name !== '' ? shape.name : 'Error',
    message: redact(typeof shape.message === 'string' ? shape.message : String(error)),
  };
  if (typeof shape.code === 'string') captured.code = shape.code;
  if (typeof shape.customErrorData?.status === 'number') {
    captured.status = shape.customErrorData.status;
  }
  return captured;
}

function redact(message: string): string {
  return message
    .replace(/key=[^&\s"']+/g, 'key=<redacted>')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '<redacted-key>')
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<redacted-jwt>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<redacted-uuid>')
    .slice(0, 600);
}

function cloudModel(app: FirebaseApp, schema: Partial<GenerationConfig>): GenerativeModel {
  return getGenerativeModel(getAI(app, { backend: new GoogleAIBackend() }), {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: MODEL_ID,
      systemInstruction: SYSTEM_PROMPT_TRIAGE,
      generationConfig: {
        responseMimeType: 'application/json',
        ...schema,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    },
  });
}

// Only for the mid-stream abort, when the triage answer streams too fast to abort inside it.
function longTextModel(app: FirebaseApp): GenerativeModel {
  return getGenerativeModel(getAI(app, { backend: new GoogleAIBackend() }), {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: MODEL_ID,
      generationConfig: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
    },
  });
}
const LONG_TEXT_PROMPT =
  'Write about 400 words, in plain text, describing a day hike in a pine forest.';

const BRANCH_A: Partial<GenerationConfig> = { responseJsonSchema: TRIAGE_SCHEMA };

function branchB(): Partial<GenerationConfig> {
  const properties = Object.fromEntries(
    TRIAGE_KEYS.map((key) => {
      const values = TRIAGE_SCHEMA.properties[key]?.enum;
      return [key, values ? Schema.enumString({ enum: [...values] }) : Schema.string()];
    }),
  );
  return { responseSchema: Schema.object({ properties, propertyOrdering: [...TRIAGE_KEYS] }) };
}

function keysInOrder(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object') return false;
    const keys = Object.keys(parsed);
    return keys.length === TRIAGE_KEYS.length && keys.every((key, i) => key === TRIAGE_KEYS[i]);
  } catch {
    return false;
  }
}

function usageOf(metadata: unknown): Usage | null {
  if (metadata === null || typeof metadata !== 'object') return null;
  const read = (name: string) => {
    const value = (metadata as Record<string, unknown>)[name];
    return typeof value === 'number' ? value : null;
  };
  return {
    promptTokenCount: read('promptTokenCount'),
    candidatesTokenCount: read('candidatesTokenCount'),
    thoughtsTokenCount: read('thoughtsTokenCount'),
    totalTokenCount: read('totalTokenCount'),
  };
}

async function timedCall(model: GenerativeModel, target: Target): Promise<CallResult> {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let text = '';
  let chunks = 0;
  let firstChunkMs: number | null = null;
  let categoryMs: number | null = null;
  let finishReason: string | null = null;
  let inferenceSource: string | null = null;
  let usage: Usage | null = null;
  let error: CapturedError | null = null;
  try {
    const result = await model.generateContentStream(target.prompt);
    result.response.catch(() => undefined);
    for await (const chunk of result.stream) {
      const piece = chunk.text();
      chunks += 1;
      if (firstChunkMs === null && piece !== '') firstChunkMs = elapsed();
      text += piece;
      const category = CATEGORY_DONE.exec(text)?.[1];
      if (
        categoryMs === null &&
        category &&
        (CATEGORY_KEYS as readonly string[]).includes(category)
      ) {
        categoryMs = elapsed();
      }
      finishReason = chunk.candidates?.[0]?.finishReason ?? finishReason;
      inferenceSource = chunk.inferenceSource ?? inferenceSource;
      usage = usageOf(chunk.usageMetadata) ?? usage;
    }
  } catch (caught) {
    error = captureError(caught);
  }
  const ok = error === null && keysInOrder(text);
  const call: CallResult = {
    ticketId: target.id,
    pass: false,
    ok,
    firstChunkMs,
    categoryMs,
    doneMs: elapsed(),
    startsWithCategory: text.trim().startsWith('{"category"'),
    categoryFirst: CATEGORY_FIRST.test(text),
    keysInOrder: keysInOrder(text),
    chunks,
    chars: text.length,
    finishReason,
    inferenceSource,
    usage,
    error,
  };
  call.pass = call.ok && call.categoryFirst && call.keysInOrder && finishReason === 'STOP';
  return call;
}

async function runBranch(branch: string, model: GenerativeModel, targets: Target[]) {
  const calls: CallResult[] = [];
  for (const target of targets) {
    const call = await timedCall(model, target);
    calls.push(call);
    log(
      `${branch} ${target.id}: ${call.pass ? 'pass' : 'FAIL'} first ${call.firstChunkMs} ms, category ${call.categoryMs} ms, done ${call.doneMs} ms, ${call.finishReason}${call.error ? `, ${call.error.name} ${call.error.status ?? ''}` : ''}`,
    );
  }
  return { branch, pass: calls.every((call) => call.pass), calls } satisfies BranchResult;
}

// Drains a stream, so its failure, if any, is the one the caller sees.
async function drain(model: GenerativeModel, prompt: string, signal?: AbortSignal) {
  const result = await model.generateContentStream(prompt, signal ? { signal } : undefined);
  result.response.catch(() => undefined);
  for await (const chunk of result.stream) chunk.text();
}

async function offlineError(model: GenerativeModel, prompt: string) {
  const realFetch = globalThis.fetch;
  // Every request of this one call goes to a port nothing listens on.
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
    realFetch('http://localhost:9/', init)) as typeof fetch;
  try {
    await drain(model, prompt);
    return null;
  } catch (caught) {
    return captureError(caught);
  } finally {
    globalThis.fetch = realFetch;
  }
}

async function caught(run: () => Promise<unknown>): Promise<CapturedError | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return captureError(error);
  }
}

async function abortBeforeHeaders(model: GenerativeModel, prompt: string) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 1);
  return caught(() => drain(model, prompt, controller.signal));
}

// Aborts as soon as the first chunk arrives; the iterator and result.response each get a handler.
async function abortMidStream(model: GenerativeModel, prompt: string) {
  const controller = new AbortController();
  const result = await model.generateContentStream(prompt, { signal: controller.signal });
  const response = result.response.then(
    () => null,
    (error: unknown) => captureError(error),
  );
  let chunks = 0;
  const stream = await caught(async () => {
    for await (const chunk of result.stream) {
      chunk.text();
      chunks += 1;
      controller.abort();
    }
  });
  return { stream, response: await response, chunks };
}

async function chromeVersion() {
  const data = (
    navigator as Navigator & {
      userAgentData?: {
        getHighEntropyValues(hints: string[]): Promise<{
          fullVersionList?: { brand: string; version: string }[];
          platformVersion?: string;
        }>;
      };
    }
  ).userAgentData;
  const values = data
    ? await data.getHighEntropyValues(['fullVersionList', 'platformVersion'])
    : {};
  const brands = values.fullVersionList ?? [];
  const pick =
    brands.find((b) => b.brand === 'Google Chrome') ??
    brands.find((b) => b.brand === 'HeadlessChrome') ??
    brands.find((b) => b.brand === 'Chromium');
  return {
    version: pick ? `${pick.brand} ${pick.version}` : 'unreported',
    fullVersionList: brands,
    headless: navigator.userAgent.includes('HeadlessChrome'),
  };
}

async function main(): Promise<void> {
  if (new URLSearchParams(location.search).get('autorun') !== '1') {
    log('add ?autorun=1 to run the D-21 probes (about 12 short cloud calls)');
    return;
  }
  const loads = Number(sessionStorage.getItem('d21-loads') ?? '0') + 1;
  sessionStorage.setItem('d21-loads', String(loads));
  const at = new Date().toISOString();
  const { app } = getFirebase();

  const fixture = (await (await fetch('/dev-api/fixture?name=spike-tickets')).json()) as {
    tickets: SpikeTicket[];
  };
  const byId = [...fixture.tickets].sort((a, b) => (a.id < b.id ? -1 : 1));
  const first = byId.slice(0, 4);
  const length = (t: SpikeTicket) => cleanTicket(ticketText(t.subject, t.body)).length;
  const longest = byId.slice(4).reduce((a, b) => (length(b) > length(a) ? b : a));
  const targets: Target[] = [];
  for (const ticket of [...first, longest]) {
    const text = cleanTicket(ticketText(ticket.subject, ticket.body));
    targets.push({
      id: ticket.id,
      prompt: buildCloudTriagePrompt({ text, nonce: await nonceOf(text) }),
    });
  }
  log(`probe start ${at}: ${targets.map((t) => t.id).join(', ')}`);

  const branchA = await runBranch('responseJsonSchema', cloudModel(app, BRANCH_A), targets);
  const branchBResult = branchA.pass
    ? null
    : await runBranch('responseSchema', cloudModel(app, branchB()), targets);
  const chosenBranch = branchA.pass
    ? 'responseJsonSchema'
    : branchBResult?.pass
      ? 'responseSchema'
      : null;

  const model = cloudModel(app, chosenBranch === 'responseSchema' ? branchB() : BRANCH_A);
  const longPrompt = targets[targets.length - 1]?.prompt ?? '';
  const offline = await offlineError(model, longPrompt);
  log(`offline: ${offline?.name} ${offline?.code ?? ''}`);
  const bare = initializeApp(firebaseConfig, 'probe-no-appcheck');
  const missingAppCheck = await caught(() => drain(cloudModel(bare, BRANCH_A), longPrompt));
  log(`missing App Check: ${missingAppCheck?.name} ${missingAppCheck?.status ?? ''}`);
  const beforeHeaders = await abortBeforeHeaders(model, longPrompt);
  log(`abort before headers: ${beforeHeaders?.name} ${beforeHeaders?.code ?? ''}`);
  let midStream = await abortMidStream(model, longPrompt);
  let midStreamPrompt = 'triage';
  if (midStream.stream === null) {
    midStream = await abortMidStream(longTextModel(app), LONG_TEXT_PROMPT);
    midStreamPrompt = 'long-text';
  }
  log(
    `abort mid-stream (${midStreamPrompt}): ${midStream.stream?.name} after ${midStream.chunks} chunk(s)`,
  );

  const calls = [...branchA.calls, ...(branchBResult?.calls ?? [])];
  const usageMax = Math.max(
    0,
    ...calls.map((c) => (c.usage?.thoughtsTokenCount ?? 0) + (c.usage?.candidatesTokenCount ?? 0)),
  );
  const results = {
    at,
    chrome: await chromeVersion(),
    sdk: 'firebase 13.3.0',
    model: MODEL_ID,
    pageLoads: loads,
    branchA,
    branchB: branchBResult,
    chosenBranch,
    usageMax,
    maxTokensSeen: calls.some((c) => c.finishReason === 'MAX_TOKENS'),
    errors: {
      offline,
      missingAppCheck,
      abortBeforeHeaders: beforeHeaders,
      abortMidStream: midStream.stream,
      abortMidStreamResponse: midStream.response,
      abortMidStreamChunks: midStream.chunks,
      abortMidStreamPrompt: midStreamPrompt,
    },
  };
  const saved = await fetch('/dev-api/put?run=probe&file=d21-results', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(results),
  });
  log(saved.ok ? `probe done: ${chosenBranch}` : `probe save failed: ${saved.status}`);
}

main().catch((error: unknown) => {
  const failure = captureError(error);
  log(`probe failed: ${failure.name}: ${failure.message}`);
  void fetch('/dev-api/put?run=probe&file=d21-failure', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ at: new Date().toISOString(), failure, log: logLines }),
  });
});
