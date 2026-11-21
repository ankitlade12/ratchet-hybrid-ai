import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  attentiveAgent,
  createLabRun,
  type LabTicket,
  ModelCallError,
  POLICIES,
  type PolicyName,
  type RouterConfig,
  recordingKey,
  type TriageAnswer,
} from '../src/index.ts';

type Answer = { ok: boolean; answer?: TriageAnswer };
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/spike-001/followup-latest.json', import.meta.url), 'utf8'),
) as {
  records: { id: string; nano3goldV2: Answer; cloudV2: Answer }[];
};
const tickets = (
  JSON.parse(
    readFileSync(new URL('./fixtures/spike-001/tickets.json', import.meta.url), 'utf8'),
  ) as { tickets: LabTicket[] }
).tickets.sort((a, b) => a.id.localeCompare(b.id));
const answers = new Map(fixture.records.map((record) => [record.id, record]));
const synthetic: LabTicket = {
  id: 'LONG',
  subject: 'Product question',
  body: 'Material details '.repeat(3000),
  gold: {
    category: 'product_question',
    urgency: 'low',
    sentiment: 'neutral',
    order_id: '',
    customer_name: '',
    amount: '',
    product: '',
  },
};
const stream = [...tickets.slice(0, 20), synthetic, ...tickets.slice(20, -8)];
const frozen = tickets.slice(-8);

function oracleRun(policy: PolicyName, config?: RouterConfig) {
  const requests: { id: string; key: string }[] = [];
  const lab = createLabRun({
    tickets: stream,
    records: { device: new Map(), cloud: new Map() },
    seed: 20261116,
    versionKeys: { triage: 'keys-triage', urgency: 'keys-urgency', draft: 'keys-draft' },
    ...(config ? { config, agent: attentiveAgent } : { policy }),
    makeAdapter: (clock) => ({
      kind: 'recorded',
      availability: async () => 'available',
      async generate(request, io) {
        if (request.tier === 'device') {
          const key = recordingKey(request);
          clock.hold(key);
          requests.push({ id: request.ticketId, key: await key });
        }
        await clock.sleep(100);
        const row = answers.get(request.ticketId);
        const result = request.tier === 'device' ? row?.nano3goldV2 : row?.cloudV2;
        if (request.tier === 'device' && request.ticketId === synthetic.id)
          throw new ModelCallError({
            tier: 'device',
            name: 'Error',
            message: 'The input is too large.',
          });
        const answer =
          request.ticketId === synthetic.id ? synthetic.gold : result?.ok ? result.answer : null;
        if (!answer)
          throw new ModelCallError({ tier: request.tier, name: 'Error', message: 'kErrorUnknown' });
        const text = JSON.stringify(
          request.task === 'urgency_check' ? { urgency: answer.urgency } : answer,
        );
        io.onText?.(text, 100);
        return {
          text,
          source: request.tier === 'device' ? 'on_device' : 'in_cloud',
          latencyMs: 100,
          firstTextMs: 100,
          finishReason: 'STOP',
          usage: null,
        };
      },
    }),
  });
  return { lab, requests };
}
const distinct = (requests: { key: string }[]) => [
  ...new Set(requests.map((request) => request.key)),
];
function subset(keys: string[], recorded: Set<string>) {
  expect(keys.filter((key) => !recorded.has(key))).toEqual([]);
}

test('all dependent policy pairs request only recorded device keys, with a sensitive retrieval-off control', async () => {
  const ratchet = oracleRun('ratchet');
  const zeroshot = oracleRun('firebase-default');
  for (const run of [ratchet, zeroshot]) {
    const events = await run.lab.run();
    expect(events.filter((event) => event.type === 'error.bug')).toEqual([]);
  }
  const streamKeys = distinct(ratchet.requests);
  const zeroKeys = distinct(zeroshot.requests);
  for (const policy of ['bank-no-gates', 'ratchet-no-shadow'] as const) {
    const run = oracleRun(policy);
    await run.lab.run();
    expect(distinct(run.requests)).toEqual(streamKeys);
  }
  const cascade = oracleRun('cascade-no-learning');
  await cascade.lab.run();
  subset(distinct(cascade.requests), new Set(zeroKeys));
  expect(zeroKeys.filter((key) => !distinct(cascade.requests).includes(key))).toEqual(
    zeroshot.requests
      .filter((request) => request.id === synthetic.id)
      .map((request) => request.key),
  );
  // Frozen recording: warmed ratchet pass, then an independent zero-shot pass, both fixedBank.
  const before = ratchet.requests.length;
  await ratchet.lab.run(frozen, { fixedBank: true });
  const zeroFrozen = oracleRun('firebase-default');
  await zeroFrozen.lab.run(frozen, { fixedBank: true });
  const frozenKeys = [
    ...distinct(ratchet.requests.slice(before)),
    ...distinct(zeroFrozen.requests),
  ];
  for (const policy of [
    'ratchet',
    'ratchet-no-shadow',
    'bank-no-gates',
    'firebase-default',
    'cascade-no-learning',
  ] as const) {
    const run = oracleRun(policy);
    const events = [...(await run.lab.run()), ...(await run.lab.run(frozen, { fixedBank: true }))];
    expect(events.filter((event) => event.type === 'error.bug')).toEqual([]);
    const base =
      policy === 'firebase-default' || policy === 'cascade-no-learning' ? zeroKeys : streamKeys;
    subset(distinct(run.requests), new Set([...base, ...frozenKeys]));
  }
  const control = oracleRun('bank-no-gates', {
    ...POLICIES['bank-no-gates'].config,
    retrieval: false,
  });
  await control.lab.run();
  expect(distinct(control.requests).some((key) => !streamKeys.includes(key))).toBe(true);
}, 120_000);
