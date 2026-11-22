import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { cueFires, isUncheckedDowngrade, needsCueCheck, sortsAsHigh } from '../src/core/cue.ts';
import { URGENCY_STATES } from '../src/events.ts';
import { cleanTicket, ticketText } from '../src/prompts/clean.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';
import { cloudTriageRequest, cueCheckRequest } from '../src/runtime/router.ts';
import { checkRig, label } from './check-rig.ts';

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/spike-001/${name}.json`, import.meta.url), 'utf8'));
const tickets: { id: string; subject: string; body: string; gold: TriageAnswer }[] =
  fixture('tickets').tickets;
const records: {
  id: string;
  gold: TriageAnswer;
  nano3goldV2: { ok: boolean; answer: TriageAnswer };
}[] = fixture('followup-latest').records;

test('frozen lexicon reproduces spike coverage', () => {
  const counts = { high: 0, medium: 0, low: 0 };
  for (const ticket of tickets)
    if (cueFires(cleanTicket(ticketText(ticket.subject, ticket.body))))
      counts[ticket.gold.urgency]++;
  expect(counts).toEqual({ high: 20, medium: 15, low: 2 });
});
test('114 valid Nano answers need exactly 16 checks and leave no high downgrade unchecked', () => {
  const valid = records.filter((r) => r.nano3goldV2.ok);
  expect(valid).toHaveLength(114);
  let checks = 0;
  for (const r of valid) {
    const ticket = tickets.find((t) => t.id === r.id);
    if (ticket === undefined) throw new Error(`Missing fixture ${r.id}`);
    const cleaned = cleanTicket(ticketText(ticket.subject, ticket.body));
    if (needsCueCheck(cleaned, r.nano3goldV2.answer.urgency)) checks++;
    if (r.gold.urgency === 'high' && r.nano3goldV2.answer.urgency !== 'high')
      expect(cueFires(cleaned)).toBe(true);
  }
  expect(checks).toBe(16);
});
test('high never needs checking; medium and low need a cue', () => {
  for (const urgency of ['high', 'medium', 'low'] as const) {
    expect(needsCueCheck('My wedding is tomorrow', urgency)).toBe(urgency !== 'high');
    expect(needsCueCheck('Just browsing', urgency)).toBe(false);
  }
});
test('display and unchecked metric cover every state, source and urgency', () => {
  for (const state of URGENCY_STATES)
    for (const displayed of ['high', 'medium', 'low'] as const) {
      expect(sortsAsHigh(state, displayed)).toBe(
        displayed === 'high' || state === 'high_check_pending' || state === 'high_unverified',
      );
      for (const source of ['on_device', 'vote', 'in_cloud', 'none'] as const)
        for (const cueFired of [true, false]) {
          expect(isUncheckedDowngrade({ cueFired, displayed, state, source })).toBe(
            cueFired &&
              displayed !== 'high' &&
              state === 'as_answered' &&
              (source === 'on_device' || source === 'vote'),
          );
        }
    }
});

test.each(['high', 'medium', 'low'] as const)(
  'cue job applies cloud verdict %s with canonical request',
  async (urgency) => {
    const r = checkRig({ cloudText: JSON.stringify({ urgency }) });
    const shown = await r.triage({ text: 'Refund before my wedding' });
    expect(shown.urgencyState).toBe('high_check_pending');
    expect(r.events.slice(-2).map((e) => e.type)).toEqual(['answer', 'check.queued']);
    await r.drain();
    expect(r.requests.filter((q) => q.tier === 'cloud')).toEqual([
      await cueCheckRequest('T', 'Refund before my wedding', r.policy, r.hash),
    ]);
    expect(r.requests.at(-1)?.task).toBe('urgency_check');
    expect(r.events.find((e) => e.type === 'check.done')).toMatchObject({
      kind: 'cue',
      result: urgency === 'high' ? 'changed' : 'same',
      urgency,
    });
    expect(r.events.at(-1)).toMatchObject({
      type: 'urgency.state',
      state: urgency === 'high' ? 'raised_after_check' : 'kept_after_check',
    });
  },
);
test.each([
  ['local-only', { localOnly: true }, {}],
  ['offline', { online: false }, {}],
  ['cloud error', {}, { error: { tier: 'cloud', name: 'Error', status: 500, message: 'failed' } }],
  [
    'App Check lock',
    {},
    { error: { tier: 'cloud', name: 'Error', status: 403, message: 'locked' } },
  ],
  ['unauthorized', {}, { error: { tier: 'cloud', name: 'Error', status: 401, message: 'locked' } }],
  ['quota', {}, { error: { tier: 'cloud', name: 'Error', status: 429, message: 'quota' } }],
  ['spend cap', {}, { error: { tier: 'cloud', name: 'Error', status: 402, message: 'cap' } }],
  ['timeout', {}, { cloudMs: 8000 }],
  ['unparseable', {}, { cloudText: '{}' }],
  ['invalid enum', {}, { cloudText: '{"urgency":"urgent"}' }],
  ['extra field', {}, { cloudText: '{"urgency":"low","category":"other"}' }],
  ['max tokens', {}, { finishReason: 'MAX_TOKENS' }],
] as const)('cue fail-safe: %s', async (_name, extra, options) => {
  const r = checkRig(options);
  const shown = await r.triage({ text: 'Wedding tomorrow', ...extra });
  await r.drain();
  const last = r.events.filter((e) => e.type === 'urgency.state').at(-1);
  expect(last?.type === 'urgency.state' ? last.state : shown.urgencyState).toBe('high_unverified');
  expect(r.events.some((e) => e.type === 'check.done')).toBe(false);
  if ('localOnly' in extra || 'online' in extra)
    expect(r.requests.every((q) => q.tier === 'device')).toBe(true);
});
test('high local and lower cloud answers need no cue job', async () => {
  for (const options of [{ device: { ...label, urgency: 'high' as const } }, { local: false }]) {
    const r = checkRig(options);
    const shown = await r.triage({ text: 'Wedding tomorrow' });
    expect(shown.urgencyState).toBe('as_answered');
    expect(r.jobs.take()).toHaveLength(0);
    expect(
      isUncheckedDowngrade({
        cueFired: true,
        displayed: shown.answer?.urgency ?? 'low',
        state: shown.urgencyState,
        source: shown.source,
      }),
    ).toBe(false);
  }
});
test('late cue result cannot overwrite agent-confirmed urgency or finalized trust', async () => {
  const r = checkRig({ cloudMs: 100 });
  await r.triage({ text: 'Wedding tomorrow' });
  const job = r.jobs.take()[0];
  if (!job) throw new Error('Expected cue job');
  const running = r.router.runJob(job, r.sink);
  await r.clock.runUntil(r.clock.sleep(1));
  await r.router.finalize(
    'T',
    { label, reason: 'confirmed', urgencyChanged: false, at: r.clock.now() },
    r.sink,
  );
  const count = r.events.length;
  await r.clock.runUntil(running);
  expect(
    r.events
      .slice(count)
      .some(
        (e) => e.type === 'urgency.state' || e.type === 'check.done' || e.type === 'trust.updated',
      ),
  ).toBe(false);
  expect(r.events.filter((e) => e.type === 'urgency.state').at(-1)).toMatchObject({
    state: 'agent_confirmed',
  });
});
test('local-only remains sticky across retriage and stale queued jobs cannot send', async () => {
  const r = checkRig({ shadow: true });
  await r.triage({ text: 'Wedding tomorrow' });
  const jobs = r.jobs.take();
  await r.triage({ text: 'Wedding tomorrow', localOnly: true });
  await r.triage({ text: 'Wedding tomorrow', localOnly: false });
  for (const job of jobs) await r.clock.runUntil(r.router.runJob(job, r.sink));
  await r.drain();
  expect(r.requests.every((q) => q.tier === 'device')).toBe(true);
  expect(await r.tickets.sends('T')).toEqual([]);
});
test('generated source, urgency and connectivity sequences never leave an unchecked downgrade', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          high: fc.boolean(),
          local: fc.boolean(),
          online: fc.boolean(),
          localOnly: fc.boolean(),
          text: fc.constantFrom('Wedding tomorrow', 'Just browsing', 'unsafe coat'),
        }),
        { minLength: 1, maxLength: 10 },
      ),
      async (cases) => {
        for (const c of cases) {
          const r = checkRig({
            local: c.local,
            device: { ...label, urgency: c.high ? 'high' : 'medium' },
          });
          const shown = await r.triage(c);
          await r.drain();
          const last = r.events.filter((e) => e.type === 'urgency.state').at(-1);
          expect(
            isUncheckedDowngrade({
              cueFired: cueFires(c.text),
              displayed: shown.answer?.urgency ?? 'low',
              state: last?.type === 'urgency.state' ? last.state : shown.urgencyState,
              source: shown.source,
            }),
          ).toBe(false);
        }
      },
    ),
    { numRuns: 50, seed: 13 },
  );
});

test.each([7999, 8000, 8001])(
  'cue deadline boundary %i suppresses late verdicts',
  async (cloudMs) => {
    const r = checkRig({ cloudMs });
    await r.triage({ text: 'Wedding tomorrow' });
    await r.drain();
    expect(r.events.filter((e) => e.type === 'check.done')).toHaveLength(cloudMs < 8000 ? 1 : 0);
    expect(r.events.filter((e) => e.type === 'check.failed')).toHaveLength(cloudMs < 8000 ? 0 : 1);
    const count = r.events.length;
    await r.clock.runUntil(r.clock.sleep(10));
    expect(r.events).toHaveLength(count);
    expect(await r.tickets.sends('T')).toHaveLength(1);
  },
);

test.each([401, 403, 429, 402])(
  'cloud window %i keeps later cue tickets unverified without sends',
  async (status) => {
    const r = checkRig({
      error: { tier: 'cloud', name: 'Error', code: 'fetch-error', status, message: 'unavailable' },
    });
    await r.triage({ text: 'Wedding tomorrow' });
    await r.drain();
    const shown = await r.triage({ ticketId: 'later', text: 'Wedding tomorrow' });
    await r.drain();
    expect(shown.urgencyState).toBe('high_unverified');
    expect(await r.tickets.sends('later')).toHaveLength(0);
    expect(
      r.events.filter((e) => e.ticketId === 'later' && e.type === 'urgency.state').at(-1),
    ).toMatchObject({ state: 'high_unverified' });
  },
);

test('duplicate job deliveries send and count once, including concurrent calls', async () => {
  const r = checkRig();
  await r.triage({ text: 'Wedding tomorrow' });
  const job = r.jobs.take()[0];
  if (!job) throw new Error('Expected cue job');
  await r.clock.runUntil(
    Promise.all([r.router.runJob(job, r.sink), r.router.runJob({ ...job }, r.sink)]),
  );
  await r.clock.runUntil(r.router.runJob(job, r.sink));
  expect(await r.tickets.sends('T')).toHaveLength(1);
  expect(r.events.filter((e) => e.type === 'check.done')).toHaveLength(1);
});

test('retriage invalidates old queued text: only the current revision is checked, from a fail-safe state', async () => {
  const r = checkRig();
  await r.triage({ text: 'Wedding tomorrow' });
  const shown = await r.triage({ text: 'Unsafe new text' });
  // The current revision queues its own check (WR-05); until it returns, the chip sorts as high.
  expect(shown.urgencyState).toBe('high_check_pending');
  expect(sortsAsHigh(shown.urgencyState, shown.answer?.urgency ?? 'low')).toBe(true);
  await r.drain();
  // The old revision's token never sends its text: the one check sent is the new text's.
  expect(r.requests.filter((q) => q.tier === 'cloud')).toEqual([
    await cueCheckRequest('T', 'Unsafe new text', r.policy, r.hash),
  ]);
  expect(await r.tickets.sends('T')).toHaveLength(1);
});

test.each(['confirmed', 'corrected', 'copied'] as const)(
  'finalize %s establishes only explicit urgency confirmation',
  async (reason) => {
    for (const urgencyChanged of [true, false]) {
      const r = checkRig();
      await r.triage({ text: 'Wedding tomorrow' });
      await r.clock.runUntil(r.clock.sleep(6000));
      await r.router.finalize('T', { reason, label, urgencyChanged, at: r.clock.now() }, r.sink);
      expect(
        r.events.some((e) => e.type === 'urgency.state' && e.state === 'agent_confirmed'),
      ).toBe(reason === 'confirmed' || (reason === 'corrected' && urgencyChanged));
      if (reason === 'copied' || (reason === 'corrected' && !urgencyChanged)) {
        expect(r.events.filter((e) => e.type === 'urgency.state').at(-1)).toMatchObject({
          state: 'high_unverified',
        });
        expect(r.events.some((e) => e.type === 'trust.updated' && e.group === 'urgency')).toBe(
          false,
        );
      }
      await r.drain();
      expect(await r.tickets.sends('T')).toHaveLength(0);
    }
  },
);

test('deferred primary triage runs through the same guarded cloud transport', async () => {
  const options = { local: false, deviceText: '{}', cloudMs: 8000 };
  const r = checkRig(options);
  expect((await r.triage()).route).toBe('deferred');
  options.cloudMs = 1;
  await r.drain();
  expect(r.events.filter((e) => e.type === 'answer').at(-1)).toMatchObject({
    source: 'in_cloud',
    verified: true,
    answer: label,
    urgencyState: 'as_answered',
  });
  expect(await r.tickets.sends('T')).toHaveLength(2);
  expect(r.events.filter((e) => e.type === 'trust.updated')).toHaveLength(0);
});

test('a retriaged ticket that defers again gets its own deferral, sent with its new text', async () => {
  const options = { local: false, deviceText: '{}', cloudMs: 8000 };
  const r = checkRig(options);
  expect((await r.triage({ text: 'Refund please' })).route).toBe('deferred');
  // The customer adds a line before the queue runs, and the cloud is still slow.
  const text = 'Refund please, it has been two weeks';
  expect((await r.triage({ text })).route).toBe('deferred');
  expect(r.events.filter((e) => e.type === 'check.queued')).toHaveLength(2);
  options.cloudMs = 1;
  await r.drain();
  const sent = r.requests.filter((q) => q.tier === 'cloud');
  expect(sent).toHaveLength(3);
  expect(sent.at(-1)).toEqual(await cloudTriageRequest('T', text, r.policy, r.hash));
  expect(r.events.filter((e) => e.type === 'answer').at(-1)).toMatchObject({
    source: 'in_cloud',
    verified: true,
    route: 'cloud',
  });
});

test('device_sample is an explicit Phase 2 bug and sends nothing', async () => {
  const r = checkRig();
  await r.router.runJob(
    { id: 'T:device_sample', ticketId: 'T', kind: 'device_sample', notBefore: 0 },
    r.sink,
  );
  expect(r.events).toMatchObject([{ type: 'error.bug', where: 'runJob:device_sample' }]);
  expect(r.requests).toHaveLength(0);
});
