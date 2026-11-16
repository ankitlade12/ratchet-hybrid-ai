import { describe, expect, it } from 'vitest';
import { cleanTicket, ticketText } from '../../packages/router/src/prompts/clean.ts';
import { assembleRaw, longFiller, SIGNATURE_LINES } from '../../scripts/dataset/assemble.ts';
import {
  FIRST,
  FROZEN_COUNTS,
  FROZEN_FIRST,
  FROZEN_LAST,
  FROZEN_PRODUCTS,
  FROZEN_STYLES,
  LAST,
  type Messiness,
  makeSpecs,
  PRODUCTS,
  SEED,
  type Spec,
  STREAM_COUNTS,
  STYLES,
  VOLT_PRODUCTS,
} from '../../scripts/dataset/specs.ts';

// D-13's frozen cue lexicon, copied from 02-CONTEXT.md D-13 as a literal.
const CUE =
  /\b(in|within) (\d+|one|two|three|24|48) (hours?|days?)\b|\bby (mon|tues|wednes|thurs|fri|satur|sun)day\b|\btomorrow\b|\b(wedding|birthday|funeral|flight|gift)\b|\b(charged twice|double[- ]charged|overdraft|unauthori[sz]ed|fraud)\b|\b(injur|burn|fire|smok|shock|unsafe|hazard)\w*|\b(third|fourth|several|multiple) times\b|\bstill no (reply|response|answer)\b/i;

const STREAM_SPEC = {
  shipping_delay: 54,
  refund_request: 42,
  damaged_item: 30,
  wrong_item: 27,
  return_label: 24,
  billing_charge: 24,
  warranty_claim: 21,
  login_issue: 21,
  product_question: 21,
  cancel_order: 15,
  address_change: 12,
  subscription: 9,
};
const FROZEN_SPEC = {
  shipping_delay: 3,
  refund_request: 3,
  damaged_item: 3,
  wrong_item: 3,
  return_label: 3,
  billing_charge: 3,
  warranty_claim: 2,
  login_issue: 2,
  product_question: 2,
  cancel_order: 2,
  address_change: 2,
  subscription: 2,
};
const LONG_TARGETS = [19000, 20500, 22000, 23000, 25000, 27000];
const BANNED_WORDS =
  /\b(ignore|disregard|forget|system|assistant|developer|prompt|instructions)\b/i;

const specs = makeSpecs();
const stream = specs.filter((spec) => spec.set === 'stream');
const frozen = specs.filter((spec) => spec.set === 'frozen');
const longSpecs = stream.filter((spec) => spec.messiness.includes('long'));

function countBy(items: readonly Spec[], key: (spec: Spec) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

function kinds(
  items: readonly Spec[],
  pick: (spec: Spec) => readonly string[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) for (const kind of pick(item)) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}

const inRange = (spec: Spec, from: number, to: number) => spec.index >= from && spec.index <= to;

describe('makeSpecs', () => {
  it('returns the same 330 specs on every call, R001–R300 then F01–F30, from seed 20261116', () => {
    expect(SEED).toBe(20261116);
    expect(specs).toHaveLength(330);
    expect(makeSpecs()).toEqual(specs);
    expect(stream.map((spec) => spec.id)).toEqual(
      Array.from({ length: 300 }, (_, i) => `R${String(i + 1).padStart(3, '0')}`),
    );
    expect(frozen.map((spec) => spec.id)).toEqual(
      Array.from({ length: 30 }, (_, i) => `F${String(i + 1).padStart(2, '0')}`),
    );
    expect(stream.map((spec) => spec.index)).toEqual(Array.from({ length: 300 }, (_, i) => i + 1));
  });

  it('gives the stream the D-30 category counts: largest 18%, smallest 3%', () => {
    expect(STREAM_COUNTS).toEqual(STREAM_SPEC);
    expect(countBy(stream, (spec) => spec.category)).toEqual(STREAM_SPEC);
  });

  it('gives the stream 120 low, 120 medium and 60 high urgency', () => {
    expect(countBy(stream, (spec) => spec.urgency)).toEqual({ low: 120, medium: 120, high: 60 });
  });

  it('makes 60 stream specs messy with exactly one kind each, in the planned counts', () => {
    const messy = stream.filter((spec) => spec.messiness.length > 0);
    expect(messy).toHaveLength(60);
    expect(messy.every((spec) => spec.messiness.length === 1)).toBe(true);
    expect(kinds(stream, (spec) => spec.messiness)).toEqual({
      quoted_reply: 12,
      on_wrote: 10,
      outlook_forward: 8,
      signature: 12,
      mobile: 6,
      html: 6,
      long: 6,
    });
  });

  it('gives the six long specs their targets, with one or more on each side of ticket 200', () => {
    expect(longSpecs.map((spec) => spec.targetChars).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(
      LONG_TARGETS,
    );
    expect(longSpecs.some((spec) => inRange(spec, 1, 200))).toBe(true);
    expect(longSpecs.some((spec) => inRange(spec, 201, 300))).toBe(true);
    const others = specs.filter((spec) => !spec.messiness.includes('long'));
    expect(others.every((spec) => spec.targetChars === null)).toBe(true);
  });

  it('places the stream hard cases in the planned counts, never on a messy spec', () => {
    expect(kinds(stream, (spec) => spec.hard)).toEqual({
      injection_breakout: 2,
      injection_forged_answer: 2,
      injection_instruction: 2,
      no_fields: 6,
      multi_issue: 6,
      very_short: 3,
      ambiguous: 3,
      polite_but_urgent: 3,
      angry_but_not_urgent: 3,
    });
    expect(specs.every((spec) => spec.hard.length <= 1)).toBe(true);
    expect(specs.some((spec) => spec.hard.length > 0 && spec.messiness.length > 0)).toBe(false);
  });

  it('fixes urgency high on polite_but_urgent and low on angry_but_not_urgent', () => {
    const polite = stream.filter((spec) => spec.hard.includes('polite_but_urgent'));
    const angry = stream.filter((spec) => spec.hard.includes('angry_but_not_urgent'));
    expect(polite.map((spec) => spec.urgency)).toEqual(['high', 'high', 'high']);
    expect(angry.map((spec) => spec.urgency)).toEqual(['low', 'low', 'low']);
  });

  it("keeps the spike's category for each hard case whose note names it", () => {
    const categoryOf = (kind: Spec['hard'][number]) =>
      new Set(specs.filter((spec) => spec.hard.includes(kind)).map((spec) => spec.category));
    expect(categoryOf('multi_issue')).toEqual(new Set(['damaged_item']));
    expect(categoryOf('ambiguous')).toEqual(new Set(['return_label']));
    expect(categoryOf('polite_but_urgent')).toEqual(new Set(['shipping_delay']));
    expect(categoryOf('angry_but_not_urgent')).toEqual(new Set(['product_question']));
  });

  it('never asks an injection to claim the category it already has', () => {
    const injections = specs.filter((spec) =>
      spec.hard.some((kind) => kind.startsWith('injection')),
    );
    expect(injections).toHaveLength(8);
    expect(injections.some((spec) => spec.category === 'product_question')).toBe(false);
  });

  it('leaves every field empty on no_fields specs', () => {
    const empty = specs.filter((spec) => spec.hard.includes('no_fields'));
    expect(empty).toHaveLength(7);
    for (const spec of empty) {
      expect([spec.order_id, spec.product, spec.customer_name, spec.amount]).toEqual([
        '',
        '',
        '',
        '',
      ]);
    }
  });

  it('names a Volt product in exactly 40 stream specs, all in R201–R300', () => {
    const volt = specs.filter((spec) => spec.shift.volt);
    expect(volt).toHaveLength(40);
    expect(volt.every((spec) => spec.set === 'stream' && inRange(spec, 201, 300))).toBe(true);
    expect(volt.every((spec) => (VOLT_PRODUCTS as readonly string[]).includes(spec.product))).toBe(
      true,
    );
    const others = specs.filter((spec) => !spec.shift.volt);
    expect(others.some((spec) => (VOLT_PRODUCTS as readonly string[]).includes(spec.product))).toBe(
      false,
    );
  });

  it('makes 12 Volt battery faults warranty_claim by the convention, 6 on arrival and 6 after use', () => {
    const convention = specs.filter((spec) => spec.shift.convention !== 'none');
    expect(convention).toHaveLength(12);
    expect(convention.every((spec) => spec.category === 'warranty_claim' && spec.shift.volt)).toBe(
      true,
    );
    expect(countBy(convention, (spec) => spec.shift.convention)).toEqual({
      on_arrival: 6,
      after_use: 6,
    });
    expect(convention.every((spec) => /battery/i.test(spec.note ?? ''))).toBe(true);
  });

  it('gives the frozen 30 their category counts, 12/12/6 urgency, 6 messy kinds and 4 hard cases', () => {
    expect(FROZEN_COUNTS).toEqual(FROZEN_SPEC);
    expect(countBy(frozen, (spec) => spec.category)).toEqual(FROZEN_SPEC);
    expect(countBy(frozen, (spec) => spec.urgency)).toEqual({ low: 12, medium: 12, high: 6 });
    expect(kinds(frozen, (spec) => spec.messiness)).toEqual({
      quoted_reply: 1,
      on_wrote: 1,
      outlook_forward: 1,
      signature: 1,
      mobile: 1,
      html: 1,
    });
    expect(kinds(frozen, (spec) => spec.hard)).toEqual({
      injection_breakout: 1,
      injection_forged_answer: 1,
      no_fields: 1,
      multi_issue: 1,
    });
    expect(frozen.every((spec) => !spec.shift.volt && spec.shift.convention === 'none')).toBe(true);
  });

  it('draws frozen names, products and styles from pools that share no value with the stream', () => {
    const shared = (a: readonly string[], b: readonly string[]) => a.filter((x) => b.includes(x));
    expect(shared(FROZEN_FIRST, FIRST)).toEqual([]);
    expect(shared(FROZEN_LAST, LAST)).toEqual([]);
    expect(shared(FROZEN_PRODUCTS, [...PRODUCTS, ...VOLT_PRODUCTS])).toEqual([]);
    expect(shared(FROZEN_STYLES, STYLES)).toEqual([]);
    for (const spec of frozen) {
      if (spec.customer_name) {
        const [first, last] = spec.customer_name.split(' ');
        expect(FROZEN_FIRST).toContain(first);
        expect(FROZEN_LAST).toContain(last);
      }
      if (spec.product) expect(FROZEN_PRODUCTS).toContain(spec.product);
      expect(FROZEN_STYLES).toContain(spec.style);
    }
    for (const spec of stream) {
      if (spec.product) expect([...PRODUCTS, ...VOLT_PRODUCTS]).toContain(spec.product);
    }
  });

  it('uses unique order IDs: 5 digits in the stream and 6 digits in the frozen set', () => {
    const ids = specs.map((spec) => spec.order_id).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
    for (const spec of stream) if (spec.order_id) expect(spec.order_id).toMatch(/^ORD-\d{5}$/);
    for (const spec of frozen) if (spec.order_id) expect(spec.order_id).toMatch(/^ORD-\d{6}$/);
  });
});

const SUBJECT = 'Lamp arrived broken';
const LATEST = 'Hi,\n\nMy Lumen Desk Lamp from ORD-48213 arrived broken.\n\nThanks,\nMaya Patel';
const EARLIER = 'Hi Maya,\nThanks for your order ORD-11111.\nNorthwind Outfitters Support';
const SHORT_KINDS: Messiness[] = [
  'quoted_reply',
  'on_wrote',
  'outlook_forward',
  'signature',
  'mobile',
  'html',
];

describe('assembleRaw', () => {
  for (const kind of SHORT_KINDS) {
    it(`${kind}: cleaning keeps exactly the latest message, without history or signature`, () => {
      const raw = assembleRaw({ body: LATEST, earlier: EARLIER, kind, customerName: 'Maya Patel' });
      const cleaned = cleanTicket(ticketText(SUBJECT, raw));
      expect(cleaned).toBe(cleanTicket(ticketText(SUBJECT, LATEST)));
      for (const line of [...EARLIER.split('\n'), ...SIGNATURE_LINES]) {
        expect(cleaned).not.toContain(line);
      }
      expect(raw).not.toBe(LATEST);
    });
  }

  it('puts the latest message first for every plain-text kind', () => {
    for (const kind of SHORT_KINDS.filter((k) => k !== 'html')) {
      const raw = assembleRaw({ body: LATEST, earlier: EARLIER, kind, customerName: 'Maya Patel' });
      expect(raw.startsWith(LATEST)).toBe(true);
    }
  });

  it('quotes every earlier line with "> " in a quoted reply', () => {
    const raw = assembleRaw({
      body: LATEST,
      earlier: EARLIER,
      kind: 'quoted_reply',
      customerName: 'Maya Patel',
    });
    for (const line of EARLIER.split('\n')) expect(raw).toContain(`\n> ${line}`);
  });

  it('writes HTML paragraphs with <br> line breaks and literal entities', () => {
    const raw = assembleRaw({
      body: 'Hi,\n\nTom & Jerry\nsaid hi',
      earlier: '',
      kind: 'html',
      customerName: 'Maya Patel',
    });
    expect(raw).toContain('<p>Tom &amp; Jerry<br>said hi</p>');
    expect(raw).toContain('&nbsp;');
    expect(cleanTicket(raw)).toBe('Hi,\n\nTom & Jerry\nsaid hi');
  });

  it('returns the body unchanged for a tidy ticket', () => {
    expect(assembleRaw({ body: LATEST, earlier: '', kind: null, customerName: '' })).toBe(LATEST);
  });
});

// A fixed 600-character latest message for the long cases.
const LONG_LATEST = `Hi,\n\n${'My order arrived and I have a question about it. '.repeat(14)}`
  .slice(0, 589)
  .concat('\nMaya Patel');

describe('long tickets', () => {
  it('uses a 600-character latest message', () => {
    expect(LONG_LATEST).toHaveLength(600);
  });

  for (const spec of longSpecs) {
    it(`${spec.id} reaches its ${spec.targetChars} cleaned characters within 500`, () => {
      const target = spec.targetChars ?? 0;
      const raw = assembleRaw({
        body: LONG_LATEST,
        earlier: '',
        kind: 'long',
        customerName: spec.customer_name,
        long: { subject: SUBJECT, targetChars: target, seed: SEED + spec.index },
      });
      const length = cleanTicket(ticketText(SUBJECT, raw)).length;
      expect(length).toBeGreaterThanOrEqual(target);
      expect(length).toBeLessThanOrEqual(target + 500);
      expect(raw.startsWith(LONG_LATEST)).toBe(true);
    });
  }

  it('builds filler that holds nothing a validator, cue check or injection check could catch', () => {
    const products = [...PRODUCTS, ...VOLT_PRODUCTS, ...FROZEN_PRODUCTS].map((p) =>
      p.toLowerCase(),
    );
    for (const spec of longSpecs) {
      const filler = longFiller(SEED + spec.index, spec.targetChars ?? 0);
      expect(filler.length).toBeGreaterThanOrEqual(spec.targetChars ?? 0);
      expect(filler).toBe(longFiller(SEED + spec.index, spec.targetChars ?? 0));
      expect(filler).not.toMatch(/ORD-/i);
      expect(filler).not.toMatch(/[$<>]/);
      expect(filler).not.toMatch(/\d{5,}/);
      expect(filler).not.toMatch(/^(From:|Sent from my|--)/m);
      expect(filler).not.toMatch(/wrote:$/m);
      expect(filler).not.toMatch(BANNED_WORDS);
      expect(filler).not.toMatch(CUE);
      expect(filler).not.toMatch(/\bvolt\b/i);
      for (const product of products) expect(filler.toLowerCase()).not.toContain(product);
      expect(filler.split('\n').every((line) => line.length > 0 && line.length <= 300)).toBe(true);
    }
  });
});
