// The property layer for the team counters (D-24, D-40; PRIV-02): over generated ticket logs, send
// ledgers and Copy records, recorded after arbitrary commits, retried, swept and raced by two
// contexts, every ticket counts once, the counts stay within their bounds, and no delta can carry
// any part of a ticket's text. The oracle is the decision text: one derivation over the whole log
// is what the ticket adds, however its commits were split.
import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import type { TicketEvent, TicketEventBody, UrgencyState } from '../../src/events.ts';
import {
  type CopyRecord,
  type DeltaMarker,
  type DeltaRow,
  deriveDeltas,
  NEW_MARKER,
} from '../../src/metrics/deltas.ts';
import { isHourKey } from '../../src/metrics/hours.ts';
import type { FinalizeReason, SendKind, SendLogEntry, Tier } from '../../src/ports.ts';
import { CATEGORY_KEYS, type TriageAnswer } from '../../src/prompts/taxonomy.ts';

const settings = { seed: 2404, numRuns: 300 };
// What the generated tickets exercised, so a property can't pass by never meeting a case.
const seen = {
  reviewed: 0,
  unreviewed: 0,
  neverSent: 0,
  afterSent: 0,
  splitReview: 0,
  urgency: 0,
  copied: 0,
  regenerated: 0,
  revised: 0,
  longText: 0,
};
const POLICY = { draftHeavyEditRatio: 0.3, cloudModelId: 'gemini-3.8-flash' };

const ANSWERS: TriageAnswer[] = [
  {
    category: 'damaged_item',
    urgency: 'medium',
    sentiment: 'negative',
    order_id: 'NW-20417',
    product: 'kettle',
    customer_name: '',
    amount: '',
  },
  {
    category: 'damaged_item',
    urgency: 'high',
    sentiment: 'negative',
    order_id: 'NW-20417',
    product: 'kettle',
    customer_name: '',
    amount: '',
  },
  {
    category: 'refund_request',
    urgency: 'low',
    sentiment: 'neutral',
    order_id: '',
    product: 'tent',
    customer_name: 'Theo',
    amount: '$89.00',
  },
];

// What a ticket's life can hold, one step at a time; the gap is the time since the step before.
type Act =
  | {
      act: 'answer';
      source: 'on_device' | 'in_cloud' | 'vote' | 'none';
      verified: boolean;
      route: 'local' | 'cloud' | 'deferred';
      answer: number;
      urgencyState: UrgencyState;
    }
  | { act: 'urgency'; state: UrgencyState }
  | { act: 'send'; kind: SendKind }
  | { act: 'check'; kind: 'shadow' | 'cue'; changed: boolean }
  | { act: 'draft'; tier: Tier }
  | { act: 'regenerate' }
  | { act: 'copy'; counted: boolean; tier: Tier | null; editRatio: number | null }
  | { act: 'finalize'; reason: FinalizeReason; label: number; explicit: boolean }
  | { act: 'retriage'; chars: number; localOnly: boolean };

const urgencyState = fc.constantFrom<UrgencyState>(
  'as_answered',
  'high_check_pending',
  'high_unverified',
  'raised_after_check',
  'kept_after_check',
  'agent_confirmed',
);
const tierArb = fc.constantFrom<Tier>('device', 'cloud');
const actArb: fc.Arbitrary<Act> = fc.oneof(
  fc.record({
    act: fc.constant('answer' as const),
    source: fc.constantFrom('on_device', 'in_cloud', 'vote', 'none'),
    verified: fc.boolean(),
    route: fc.constantFrom('local', 'cloud', 'deferred'),
    answer: fc.integer({ min: 0, max: ANSWERS.length - 1 }),
    urgencyState,
  }),
  fc.record({ act: fc.constant('urgency' as const), state: urgencyState }),
  fc.record({
    act: fc.constant('send' as const),
    kind: fc.constantFrom<SendKind>('triage', 'shadow', 'cue', 'draft'),
  }),
  fc.record({
    act: fc.constant('check' as const),
    kind: fc.constantFrom('shadow', 'cue'),
    changed: fc.boolean(),
  }),
  fc.record({ act: fc.constant('draft' as const), tier: tierArb }),
  fc.record({ act: fc.constant('regenerate' as const) }),
  fc.record({
    act: fc.constant('copy' as const),
    counted: fc.boolean(),
    tier: fc.option(tierArb, { nil: null }),
    editRatio: fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null }),
  }),
  fc.record({
    act: fc.constant('finalize' as const),
    reason: fc.constantFrom<FinalizeReason>('confirmed', 'corrected', 'copied'),
    label: fc.integer({ min: 0, max: ANSWERS.length - 1 }),
    explicit: fc.boolean(),
  }),
  fc.record({
    act: fc.constant('retriage' as const),
    chars: fc.integer({ min: 0, max: 27_060 }),
    localOnly: fc.boolean(),
  }),
);

// Gaps of a few ms to several hours, so tickets cross hours and days.
const gapArb = fc.oneof(
  fc.integer({ min: 1, max: 2_000 }),
  fc.integer({ min: 1, max: 3 * 3_600_000 }),
);

const storyArb = fc.record({
  start: fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 11, 31) }),
  chars: fc.integer({ min: 0, max: 27_060 }),
  localOnly: fc.boolean(),
  steps: fc.array(fc.tuple(actArb, gapArb), { maxLength: 40 }),
  // Local only turned on mid-ticket, as an offset from the start, or never.
  localOnlyAfter: fc.option(fc.integer({ min: 0, max: 6 * 3_600_000 }), { nil: null }),
});

type Story = typeof storyArb extends fc.Arbitrary<infer T> ? T : never;

// What the runtime writes, in time order, one strictly later than the one before.
type Item =
  | { kind: 'event'; event: TicketEvent }
  | { kind: 'send'; entry: SendLogEntry }
  | { kind: 'copy'; copy: CopyRecord };

type Ticket = { items: Item[]; localOnlySince: number | null };

function build(story: Story, text = ''): Ticket {
  const items: Item[] = [];
  let at = story.start;
  let seq = 0;
  const event = (body: TicketEventBody) => {
    items.push({
      kind: 'event',
      event: { v: 1, ticketId: 't-1', seq, at, ...body } as TicketEvent,
    });
    seq += 1;
    at += 1;
  };
  const fields = (answer: TriageAnswer): TriageAnswer =>
    text === ''
      ? answer
      : { ...answer, product: text.slice(0, 80), customer_name: text.slice(-40) };
  event({ type: 'received', localOnly: story.localOnly, online: true, chars: story.chars });
  for (const [step, gap] of story.steps) {
    at += gap;
    switch (step.act) {
      case 'answer':
        event({
          type: 'answer',
          source: step.source,
          verified: step.verified,
          route: step.route,
          answer: step.source === 'none' ? null : fields(ANSWERS[step.answer] as TriageAnswer),
          urgencyState: step.urgencyState,
        });
        break;
      case 'urgency':
        event({ type: 'urgency.state', state: step.state });
        break;
      case 'send':
        items.push({
          kind: 'send',
          entry: { ticketId: 't-1', kind: step.kind, at, promptHash: 'h' },
        });
        at += 1;
        event({ type: 'cloud.send', kind: step.kind, promptHash: 'h' });
        break;
      case 'check':
        event({
          type: 'check.done',
          kind: step.kind,
          result: step.changed ? 'changed' : 'same',
          answer: step.kind === 'shadow' ? fields(ANSWERS[0] as TriageAnswer) : null,
          urgency: step.kind === 'cue' ? 'high' : null,
        });
        break;
      case 'draft':
        event({ type: 'draft.started', tier: step.tier, reason: 'auto', promptHash: 'd' });
        if (text !== '') event({ type: 'draft.delta', text: text.slice(0, 200) });
        event({ type: 'draft.done', tier: step.tier, text, latencyMs: 900 });
        break;
      case 'regenerate':
        event({ type: 'draft.regenerate' });
        break;
      case 'copy': {
        const copy: CopyRecord = { at, counted: step.counted, tier: step.tier };
        if (step.editRatio !== null) copy.editRatio = step.editRatio;
        items.push({ kind: 'copy', copy });
        at += 1;
        break;
      }
      case 'finalize':
        event({
          type: 'finalized',
          reason: step.reason,
          label: fields(ANSWERS[step.label] as TriageAnswer),
        });
        if (step.explicit) event({ type: 'urgency.state', state: 'agent_confirmed' });
        break;
      case 'retriage':
        event({ type: 'received', localOnly: step.localOnly, online: true, chars: step.chars });
        if (text !== '') {
          event({
            type: 'cloud.unavailable',
            kind: 'triage',
            error: { tier: 'cloud', name: 'Error', message: text.slice(0, 120) },
          });
        }
        break;
    }
  }
  return {
    items,
    localOnlySince: story.localOnlyAfter === null ? null : story.start + story.localOnlyAfter,
  };
}

// The ticket as a recorder pass sees it: the first `events` events, `sends` ledger entries and
// `copies` Copy records.
function view(ticket: Ticket) {
  return {
    events: ticket.items.flatMap((item) => (item.kind === 'event' ? [item.event] : [])),
    sends: ticket.items.flatMap((item) => (item.kind === 'send' ? [item.entry] : [])),
    copies: ticket.items.flatMap((item) => (item.kind === 'copy' ? [item.copy] : [])),
  };
}

function derive(
  ticket: Ticket,
  seen: { events: number; sends: number; copies: number },
  marker: DeltaMarker,
) {
  const all = view(ticket);
  return deriveDeltas({
    events: all.events.slice(0, seen.events),
    sends: all.sends.slice(0, seen.sends),
    copies: all.copies.slice(0, seen.copies),
    marker,
    policy: POLICY,
    localOnlySince: ticket.localOnlySince,
  });
}

// Counts summed by team, hour and key, every value checked to be a non-negative integer.
type Totals = Map<string, number>;
function add(totals: Totals, rows: readonly DeltaRow[]): void {
  for (const row of rows) {
    expect(isHourKey(row.hourKey)).toBe(true);
    for (const [key, n] of [...Object.entries(row.hours), ...Object.entries(row.hourDetail)]) {
      expect(Number.isSafeInteger(n) && n >= 0).toBe(true);
      if (n === 0) continue;
      const id = `${row.team} ${row.hourKey} ${key}`;
      totals.set(id, (totals.get(id) ?? 0) + n);
    }
  }
}

function sum(totals: Totals, key: string, team?: string): number {
  let n = 0;
  for (const [id, value] of totals) {
    const [rowTeam, , rowKey] = id.split(' ');
    if (rowKey === key && (team === undefined || rowTeam === team)) n += value;
  }
  return n;
}

// The bounds every ticket's counts keep (D-23, D-24): once, never sent at most reviewed, sent
// after review at most never sent, at most one answerer and one finalization reason.
function expectBounds(totals: Totals, ticket: Ticket): void {
  const reviewed = sum(totals, 'reviewed');
  const finalized = view(ticket).events.some((event) => event.type === 'finalized');
  expect(reviewed).toBe(finalized ? 1 : 0);
  expect(sum(totals, 'neverSent')).toBeLessThanOrEqual(reviewed);
  expect(sum(totals, 'afterSent')).toBeLessThanOrEqual(sum(totals, 'neverSent'));
  expect(
    sum(totals, 'byNanoV') + sum(totals, 'byNanoU') + sum(totals, 'byCloud'),
  ).toBeLessThanOrEqual(reviewed);
  expect(sum(totals, 'finConfirmed') + sum(totals, 'finCorrected')).toBeLessThanOrEqual(reviewed);
  expect(sum(totals, 'baseTriage')).toBe(reviewed);
  expect(sum(totals, 'baseDraft')).toBeLessThanOrEqual(reviewed);
  expect(sum(totals, 'localOnly')).toBeLessThanOrEqual(reviewed);
  for (const who of ['NanoV', 'NanoU', 'Cloud']) {
    expect(sum(totals, `triAg${who}`)).toBeLessThanOrEqual(sum(totals, `by${who}`));
    expect(sum(totals, `urgAg${who}`) + sum(totals, `urgDis${who}`)).toBeLessThanOrEqual(
      sum(totals, `by${who}`),
    );
  }
  for (const tier of ['Dev', 'Cloud']) {
    expect(sum(totals, `drShown${tier}`)).toBeLessThanOrEqual(1);
    expect(sum(totals, `drCopied${tier}`)).toBeLessThanOrEqual(1);
    expect(sum(totals, `drLight${tier}`)).toBeLessThanOrEqual(sum(totals, `drCopied${tier}`));
  }
  // Never sent and sent after review live only in the review's own row, the hour it counted in,
  // so no day or range can read more sent after review than never sent.
  for (const [id, value] of totals) {
    const [team, hour, key] = id.split(' ');
    if (key !== 'neverSent' && key !== 'afterSent') continue;
    expect(team).toBe('review');
    expect(value).toBeLessThanOrEqual(totals.get(`review ${hour} reviewed`) ?? 0);
    if (key === 'afterSent')
      expect(value).toBeLessThanOrEqual(totals.get(`review ${hour} neverSent`) ?? 0);
  }
}

// One derivation over everything: what the ticket adds.
function once(ticket: Ticket): Totals {
  const all = view(ticket);
  const totals: Totals = new Map();
  const seen = { events: all.events.length, sends: all.sends.length, copies: all.copies.length };
  add(totals, derive(ticket, seen, NEW_MARKER).rows);
  return totals;
}

// How far into the timeline each item kind reaches after the first `cut` items.
function prefix(ticket: Ticket, cut: number) {
  const seen = { events: 0, sends: 0, copies: 0 };
  for (const item of ticket.items.slice(0, cut)) {
    if (item.kind === 'event') seen.events += 1;
    else if (item.kind === 'send') seen.sends += 1;
    else seen.copies += 1;
  }
  return seen;
}

// A pass after a commit: sometimes its transaction fails and nothing lands (a retry follows),
// sometimes a second context runs right after it from the new marker.
const passArb = fc.record({
  cut: fc.nat(),
  outcome: fc.constantFrom('applied', 'dropped', 'twice'),
});

test.prop([storyArb, fc.array(passArb, { maxLength: 25 })], settings)(
  'however the commits split, retry, race and sweep, a ticket adds exactly what one derivation over its whole log adds',
  (story, passes) => {
    const ticket = build(story);
    const n = ticket.items.length;
    const cuts = [
      ...passes.map((pass) => ({ ...pass, cut: pass.cut % (n + 1) })),
      { cut: n, outcome: 'applied' as const },
    ].sort((a, b) => a.cut - b.cut);
    let marker = NEW_MARKER;
    const totals: Totals = new Map();
    for (const pass of cuts) {
      const result = derive(ticket, prefix(ticket, pass.cut), marker);
      if (pass.outcome === 'dropped') continue;
      add(totals, result.rows);
      marker = result.marker;
      if (pass.outcome === 'twice') {
        // The other context's transaction runs next, from the marker this one moved.
        const again = derive(ticket, prefix(ticket, pass.cut), marker);
        expect(again.rows).toEqual([]);
        marker = again.marker;
      }
    }
    // The boot sweep: one more pass over everything adds nothing.
    expect(derive(ticket, prefix(ticket, n), marker).rows).toEqual([]);
    expect(totals).toEqual(once(ticket));
    expectBounds(totals, ticket);
    if (sum(totals, 'reviewed') > 0) seen.reviewed += 1;
    else seen.unreviewed += 1;
    if (sum(totals, 'neverSent') > 0) seen.neverSent += 1;
    if (sum(totals, 'afterSent') > 0) seen.afterSent += 1;
    if (sum(totals, 'urgAgNanoV') + sum(totals, 'urgDisCloud') + sum(totals, 'urgAgCloud') > 0)
      seen.urgency += 1;
    if (sum(totals, 'drCopiedDev') + sum(totals, 'drCopiedCloud') > 0) seen.copied += 1;
    if (sum(totals, 'drRegenDev') + sum(totals, 'drRegenCloud') > 0) seen.regenerated += 1;
    if (sum(totals, 'afterRevised') > 0) seen.revised += 1;
    // The review and a later count of it landed in different passes.
    if (cuts.filter((pass) => pass.outcome !== 'dropped').length > 2 && sum(totals, 'reviewed') > 0)
      seen.splitReview += 1;
  },
);

test.prop(
  [storyArb, fc.array(fc.tuple(fc.nat(), fc.nat(), fc.nat()), { maxLength: 25 })],
  settings,
)(
  'in any commit order of the log, ledger and Copy records, every ticket counts once and within its bounds',
  (story, cuts) => {
    const ticket = build(story);
    const all = view(ticket);
    // Each store's writes land in order, but the three stores land in any order relative to one
    // another (another context's ledger write, a Copy recorded late).
    const sorted = (index: 0 | 1 | 2, length: number) =>
      [...cuts.map((cut) => cut[index] % (length + 1)), length].sort((a, b) => a - b);
    const events = sorted(0, all.events.length);
    const sends = sorted(1, all.sends.length);
    const copies = sorted(2, all.copies.length);
    let marker = NEW_MARKER;
    const totals: Totals = new Map();
    for (let i = 0; i < events.length; i += 1) {
      const seen = {
        events: events[i] ?? 0,
        sends: sends[i] ?? 0,
        copies: copies[i] ?? 0,
      };
      const result = derive(ticket, seen, marker);
      add(totals, result.rows);
      marker = result.marker;
    }
    expectBounds(totals, ticket);
  },
);

// Ticket texts as they come (PRIV-02): any unicode, HTML and entities, and up to the dataset's
// longest ticket, 27,000 characters.
const textArb = fc.oneof(
  fc.string({ unit: 'grapheme', minLength: 8, maxLength: 400 }),
  fc
    .array(
      fc.constantFrom(
        '&amp;',
        '&lt;b&gt;',
        '&#x1F600;',
        '<p>',
        '</p>',
        'é',
        String.fromCharCode(0x202e),
        '"',
        "'",
        '\\',
      ),
      { minLength: 4, maxLength: 200 },
    )
    .map((parts) => parts.join('')),
  fc.string({ unit: 'grapheme-ascii', minLength: 20_000, maxLength: 27_000 }),
);

// Every run of 8 characters of the text (PRIV-02's proof searches for each).
function windows(text: string): Set<string> {
  const found = new Set<string>();
  for (let i = 0; i + 8 <= text.length; i += 1) found.add(text.slice(i, i + 8));
  return found;
}

function leaked(text: string, payload: string): string[] {
  const inPayload = windows(payload);
  return [...windows(text)].filter((window) => inPayload.has(window));
}

test.prop([storyArb, textArb], { seed: 2405, numRuns: 60 })(
  'no 8-character run of the ticket’s text reaches any delta, however its text fills the log',
  (story, text) => {
    // The ticket's text in every place a log can carry it: the answer's fields, the label's, the
    // draft and its stream, a check's answer and an error's message.
    const ticket = build({ ...story, chars: text.length }, text);
    const all = view(ticket);
    const full = { events: all.events.length, sends: all.sends.length, copies: all.copies.length };
    const half = prefix(ticket, Math.floor(ticket.items.length / 2));
    const first = derive(ticket, half, NEW_MARKER);
    const rest = derive(ticket, full, first.marker);
    const whole = derive(ticket, full, NEW_MARKER);
    const payload = JSON.stringify([first, rest, whole]);
    expect(leaked(text, payload)).toEqual([]);
    if (text.length >= 20_000) seen.longText += 1;
  },
);

test('a zero-length ticket still yields only integer counters', () => {
  const ticket = build(
    {
      start: Date.UTC(2026, 10, 22, 9),
      chars: 0,
      localOnly: false,
      localOnlyAfter: null,
      steps: [
        [{ act: 'send', kind: 'triage' }, 10],
        [
          {
            act: 'answer',
            source: 'in_cloud',
            verified: true,
            route: 'cloud',
            answer: 0,
            urgencyState: 'as_answered',
          },
          1_000,
        ],
        [{ act: 'draft', tier: 'cloud' }, 100],
        [{ act: 'send', kind: 'cue' }, 100],
        [{ act: 'finalize', reason: 'corrected', label: 1, explicit: true }, 9_000],
      ],
    },
    '',
  );
  const totals = once(ticket);
  expect(sum(totals, 'reviewed')).toBe(1);
  expect(sum(totals, 'costMicro')).toBeGreaterThan(0);
  for (const value of totals.values()) expect(Number.isSafeInteger(value)).toBe(true);
});

test('the generated categories are real ones', () => {
  for (const answer of ANSWERS) expect(CATEGORY_KEYS).toContain(answer.category);
});

test('the generated tickets met every case the properties are about', () => {
  for (const [name, count] of Object.entries(seen)) expect([name, count > 0]).toEqual([name, true]);
});
