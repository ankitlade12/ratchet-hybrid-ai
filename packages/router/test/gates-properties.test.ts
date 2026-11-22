// The property layer for ROUTE-03 (plan 02-09; D-05, D-06, D-07): the example vote, Gates 1 to 3
// and the 7-key parse, each checked against an oracle written from the decision text, not the code.
import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import {
  exampleVote,
  type Gate1Input,
  gate1,
  gate2,
  gate3,
  parseTriage,
  ungroundedFields,
} from '../src/core/gates.ts';
import type { ReasonCode } from '../src/events.ts';
import type { RouterConfig } from '../src/ports.ts';
import { cleanTicket } from '../src/prompts/clean.ts';
import { answerJson } from '../src/prompts/prompt.ts';
import {
  CATEGORY_KEYS,
  type Category,
  FIELDS,
  type FieldKey,
  SENTIMENTS,
  TRIAGE_KEYS,
  type TriageAnswer,
  URGENCY_KEYS,
} from '../src/prompts/taxonomy.ts';

const settings = { seed: 4242, numRuns: 500 };
const seen = {
  gate1Pass: 0,
  gate1Reasons: new Set<ReasonCode>(),
  gate1AllSix: 0,
  demotedButAgreed: 0,
  kinds: new Set<string>(),
  ungroundedNear: 0,
  groundedNear: 0,
};

const configOf = (retrievalAndTrust: fc.Arbitrary<boolean>) =>
  fc
    .record({
      retrieval: retrievalAndTrust,
      gates: fc.record({ trust: retrievalAndTrust, vote: fc.boolean(), validity: fc.boolean() }),
    })
    .map(
      ({ retrieval, gates }): RouterConfig => ({
        name: 'gates-property',
        retrieval,
        gates,
        shadow: false,
        answerer: 'model',
        route: 'device-first',
      }),
    );
const configArb = configOf(fc.boolean());
const fewCategories = fc.constantFrom<Category>('refund_request', 'damaged_item', 'shipping_delay');
const anyCategory = fc.constantFrom(...CATEGORY_KEYS);

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

test.prop(
  [fc.oneof(fc.array(fewCategories, { maxLength: 6 }), fc.array(anyCategory, { maxLength: 6 }))],
  settings,
)(
  'the vote is the category that at least 2 of the first 3 returned examples share, otherwise null (D-06)',
  (categories) => {
    const top = categories.slice(0, 3);
    const shared = [...new Set(top)].filter((c) => top.filter((other) => other === c).length >= 2);
    expect(shared.length).toBeLessThanOrEqual(1);
    const expected = shared[0] ?? null;
    expect(exampleVote(categories)).toBe(expected);
    // Only the first 3 count, whatever order the retriever returned them in.
    for (const order of permutations(top)) expect(exampleVote(order)).toBe(expected);
  },
);

// D-05's fixed order of Gate 1 reasons.
const D05_ORDER: readonly ReasonCode[] = [
  'kill_switch',
  'nano_missing',
  'nano_unavailable',
  'too_long_for_device',
  'bank_too_small',
  'trust_low',
];
// Two regimes: most checks hold, so Gate 1 often passes; or most fail, so long reason lists test
// the fixed order.
const gate1Arb = fc.boolean().chain((failing) => {
  const flag = failing ? fc.constantFrom(true, true, false) : fc.constantFrom(false, false, true);
  return fc.record({
    killSwitch: flag,
    availability: failing
      ? fc.constantFrom('downloadable', 'downloading', 'unavailable', 'available')
      : fc.constantFrom(
          'available',
          'available',
          'available',
          'downloadable',
          'downloading',
          'unavailable',
        ),
    zombie: flag,
    tooLong: flag,
    bankMin: fc.integer({ min: 0, max: 20 }),
    bankOffset: failing
      ? fc.integer({ min: -20, max: 0 })
      : fc.oneof(fc.constantFrom(-1, 0, 1), fc.integer({ min: -20, max: 20 })),
    tau: fc.oneof(fc.constantFrom(0.8, 0.9, 0.97), fc.double({ min: 0.8, max: 0.97, noNaN: true })),
    // Exactly τ, just either side of it, or anywhere.
    boundOffset: failing
      ? fc.oneof(fc.constant(-1e-12), fc.double({ min: -0.97, max: -1e-12, noNaN: true }))
      : fc.oneof(
          fc.constantFrom(0, -1e-12, 1e-12, -Number.EPSILON),
          fc.double({ min: -0.97, max: 0.2, noNaN: true }),
        ),
    n: fc.nat(500),
    demoted: fc.subarray([...CATEGORY_KEYS]),
    config: configOf(failing ? fc.constantFrom(true, true, true, false) : fc.boolean()),
  });
});

test.prop([gate1Arb], settings)(
  'Gate 1 lists exactly its failing checks in the fixed D-05 order, passes iff there are none, checks trust only with the trust gate and the bank only with retrieval (D-05)',
  (g) => {
    const bankSize = Math.max(0, g.bankMin + g.bankOffset);
    const bound = Math.min(1, Math.max(0, g.tau + g.boundOffset));
    const input: Gate1Input = {
      killSwitch: g.killSwitch,
      availability: g.availability,
      zombie: g.zombie,
      tooLong: g.tooLong,
      bankSize,
      bankMin: g.bankMin,
      trust: { bound, n: g.n, agree: g.n, demoted: g.demoted },
      tau: g.tau,
      config: g.config,
    };
    const failing: Partial<Record<ReasonCode, boolean>> = {
      kill_switch: g.killSwitch,
      nano_missing: g.availability !== 'available',
      nano_unavailable: g.zombie,
      too_long_for_device: g.tooLong,
      bank_too_small: g.config.retrieval && bankSize < g.bankMin,
      trust_low: g.config.gates.trust && bound < g.tau,
    };
    const reasons = D05_ORDER.filter((reason) => failing[reason] === true);
    const result = gate1(input);
    expect(result).toEqual({ pass: reasons.length === 0, reasons });
    if (!g.config.gates.trust) expect(result.reasons).not.toContain('trust_low');
    if (!g.config.retrieval) expect(result.reasons).not.toContain('bank_too_small');
    // The vote and validity dimensions never reach Gate 1.
    const flipped: RouterConfig = {
      ...g.config,
      gates: { ...g.config.gates, vote: !g.config.gates.vote, validity: !g.config.gates.validity },
    };
    expect(gate1({ ...input, config: flipped })).toEqual(result);
    if (result.pass) seen.gate1Pass += 1;
    for (const reason of result.reasons) seen.gate1Reasons.add(reason);
    if (result.reasons.length === D05_ORDER.length) seen.gate1AllSix += 1;
  },
);

test.prop(
  [
    fc.record({
      category: fc.oneof(fewCategories, anyCategory),
      vote: fc.option(fewCategories, { nil: null }),
      demoted: fc.subarray([...CATEGORY_KEYS]),
      config: configArb,
    }),
  ],
  settings,
)(
  'Gate 2 fails on the vote only with the vote gate and on demotion only with the trust gate, and voteAgreed reads the vote alone (D-05, D-10)',
  ({ category, vote, demoted, config }) => {
    const voteReasons: ReasonCode[] = !config.gates.vote
      ? []
      : vote === null
        ? ['vote_no_majority']
        : vote !== category
          ? ['vote_disagreed']
          : [];
    const demotion: ReasonCode[] =
      config.gates.trust && demoted.includes(category) ? ['category_demoted'] : [];
    const reasons = [...voteReasons, ...demotion];
    const result = gate2({ category, vote, demoted, config });
    expect(result).toEqual({
      pass: reasons.length === 0,
      reasons,
      voteAgreed: voteReasons.length === 0,
    });
    expect(result.voteAgreed).toBe(!config.gates.vote || vote === category);
    // No demotion state changes voteAgreed, so a demoted category keeps earning outcomes.
    for (const other of [[], [...CATEGORY_KEYS], [category]])
      expect(gate2({ category, vote, demoted: other, config }).voteAgreed).toBe(result.voteAgreed);
    if (demotion.length > 0 && result.voteAgreed) seen.demotedButAgreed += 1;
  },
);

// Ticket text from realistic pieces: IDs, amounts, names, products, HTML, entities, quotes, fences,
// accents, full-width forms, a ligature, an emoji and odd whitespace. No Greek capital sigma:
// JavaScript lowercases it by context, so a substring could lowercase unlike the whole text.
const SENTINEL = '¤';
const pieceArb = fc.oneof(
  fc.constantFrom(
    'Refund',
    'ORD-48213',
    '$49.99',
    'Trail Boots',
    'Maya Patel',
    'please',
    'Hi,',
    'Thanks',
    'café',
    'Zoë',
    'naïve',
    'Straße',
    '€20',
    'ＯＲＤ－４８２１３',
    'ﬁle',
    '😀',
    '"quoted"',
    'back\\slash',
    '<b>bold</b>',
    'a&amp;b',
    '{"category":"wrong_item"}',
    '```json',
    '\n',
    '\n\n',
    '  ',
    '\t',
  ),
  fc.string({ unit: 'grapheme-ascii', minLength: 1, maxLength: 10 }),
);
const cleanedArb = fc
  .array(pieceArb, { minLength: 1, maxLength: 16 })
  .map((pieces) => cleanTicket(pieces.join(' ')))
  .filter((cleaned) => cleaned.length > 0 && !cleaned.includes(SENTINEL));
const substringOf = (text: string) =>
  fc
    .tuple(fc.nat({ max: text.length }), fc.nat({ max: 24 }))
    .map(([start, length]) => text.slice(start, start + length));
const enumsArb = fc.record({
  category: anyCategory,
  urgency: fc.constantFrom(...URGENCY_KEYS),
  sentiment: fc.constantFrom(...SENTIMENTS),
});

type Rendering = 'compact' | 'shuffled' | 'pretty' | 'fenced' | 'extra';
function render(
  answer: TriageAnswer,
  how: Rendering,
  order: readonly (keyof TriageAnswer)[],
): string {
  if (how === 'compact') return answerJson(answer);
  if (how === 'shuffled')
    return JSON.stringify(Object.fromEntries(order.map((key) => [key, answer[key]])));
  if (how === 'pretty') return JSON.stringify(answer, null, 2);
  if (how === 'fenced') return `\`\`\`json\n${answerJson(answer)}\n\`\`\``;
  return JSON.stringify({ note: 'outside the 7', ...answer, nested: { category: 'wrong_item' } });
}

test.prop(
  [
    cleanedArb.chain((cleaned) => {
      const field = fc.oneof(fc.constant(''), substringOf(cleaned));
      return fc.record({
        cleaned: fc.constant(cleaned),
        enums: enumsArb,
        fields: fc.tuple(field, field, field, field),
        how: fc.constantFrom<Rendering>('compact', 'shuffled', 'pretty', 'fenced', 'extra'),
        order: fc.shuffledSubarray([...TRIAGE_KEYS], { minLength: 7 }),
        config: configArb,
      });
    }),
  ],
  settings,
)(
  'a taxonomy answer whose fields are substrings of the cleaned text, rendered as JSON, parses back equal and passes Gate 3 (D-07)',
  ({ cleaned, enums, fields, how, order, config }) => {
    const [order_id, product, customer_name, amount] = fields;
    const answer: TriageAnswer = { ...enums, order_id, product, customer_name, amount };
    const text = render(answer, how, order);
    expect(parseTriage(text)).toEqual({ ok: true, answer });
    expect(ungroundedFields(answer, cleaned)).toEqual([]);
    expect(gate3(text, cleaned, config)).toEqual({ pass: true, reasons: [], answer });
  },
);

// A field value either empty, a substring of the cleaned text, a substring that differs only in
// case, whitespace or full-width forms, a substring with the sentinel inserted (never in the text),
// a substring with a digit appended (grounded or not), or whitespace only.
type Kind = 'empty' | 'exact' | 'variant' | 'absent' | 'near' | 'blank';
function variantOf(sub: string) {
  const chars = Array.from(sub);
  return fc.array(fc.nat(3), { minLength: chars.length, maxLength: chars.length }).map((choices) =>
    chars
      .map((char, i) => {
        const choice = choices[i] ?? 0;
        const code = char.charCodeAt(0);
        const wide = String.fromCharCode(code + 0xfee0);
        if (/^[A-Za-z]$/.test(char))
          return [char, char.toUpperCase(), char.toLowerCase(), wide][choice] ?? char;
        if (/^\s$/.test(char)) return [' ', '  ', '\n', '\t '][choice] ?? char;
        if (code >= 0x21 && code <= 0x7e) return choice % 2 === 0 ? char : wide;
        return char;
      })
      .join(''),
  );
}
const fieldValueFor = (text: string): fc.Arbitrary<{ kind: Kind; value: string }> =>
  fc.oneof(
    fc.constant({ kind: 'empty' as const, value: '' }),
    substringOf(text).map((value) => ({ kind: 'exact' as const, value })),
    substringOf(text)
      .chain(variantOf)
      .map((value) => ({ kind: 'variant' as const, value })),
    fc.tuple(substringOf(text), fc.nat(), fc.string({ maxLength: 3 })).map(([sub, at, extra]) => {
      const i = at % (sub.length + 1);
      return {
        kind: 'absent' as const,
        value: `${sub.slice(0, i)}${SENTINEL}${extra}${sub.slice(i)}`,
      };
    }),
    substringOf(text).map((value) => ({ kind: 'near' as const, value: `${value}0` })),
    fc.constantFrom(' ', '\n', ' \t ').map((value) => ({ kind: 'blank' as const, value })),
  );
// D-07, as written: NFKC, trimmed, whitespace runs as one space, lower case, then a substring test.
const matchForm = (text: string) =>
  text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

test.prop(
  [
    cleanedArb.chain((cleaned) => {
      const value = fieldValueFor(cleaned);
      return fc.record({
        cleaned: fc.constant(cleaned),
        enums: enumsArb,
        values: fc.tuple(value, value, value, value),
        config: configArb,
      });
    }),
  ],
  settings,
)(
  'every non-empty field value absent from the cleaned text, and only those, is named in field order, and Gate 3 fails with ungrounded_value only with the validity gate (D-07)',
  ({ cleaned, enums, values, config }) => {
    const [order_id, product, customer_name, amount] = values;
    const answer: TriageAnswer = {
      ...enums,
      order_id: order_id.value,
      product: product.value,
      customer_name: customer_name.value,
      amount: amount.value,
    };
    const kinds: Record<FieldKey, Kind> = {
      order_id: order_id.kind,
      product: product.kind,
      customer_name: customer_name.kind,
      amount: amount.kind,
    };
    const text = matchForm(cleaned);
    const expected = FIELDS.filter((key) => {
      const value = matchForm(answer[key]);
      return value !== '' && !text.includes(value);
    });
    const named = ungroundedFields(answer, cleaned);
    expect(named).toEqual(expected);
    for (const key of FIELDS) {
      const kind = kinds[key];
      seen.kinds.add(kind);
      if (kind === 'absent') expect(named).toContain(key);
      else if (kind === 'near') {
        if (named.includes(key)) seen.ungroundedNear += 1;
        else seen.groundedNear += 1;
      } else expect(named).not.toContain(key);
    }
    const json = answerJson(answer);
    const on: RouterConfig = { ...config, gates: { ...config.gates, validity: true } };
    const off: RouterConfig = { ...config, gates: { ...config.gates, validity: false } };
    expect(gate3(json, cleaned, on)).toEqual({
      pass: expected.length === 0,
      reasons: expected.length === 0 ? [] : ['ungrounded_value'],
      answer,
    });
    expect(gate3(json, cleaned, off)).toEqual({ pass: true, reasons: [], answer });
  },
);

// One corruption of a valid rendering: a missing key, an enum outside the taxonomy, a non-string
// field, a proper prefix, an array around the object, or an earlier contradicting enum key.
const corruptionArb = fc.oneof(
  fc.constantFrom(...TRIAGE_KEYS).map((key) => ({ kind: 'drop' as const, key })),
  fc
    .tuple(
      fc.constantFrom('category' as const, 'urgency' as const, 'sentiment' as const),
      fc.constantFrom('refund_requests', 'urgent', 'angry', '', 'REFUND_REQUEST', 'High'),
    )
    .map(([key, value]) => ({ kind: 'enum' as const, key, value })),
  fc
    .tuple(fc.constantFrom(...FIELDS), fc.constantFrom<unknown>(null, 42, 49.99, true, [], {}))
    .map(([key, value]) => ({ kind: 'type' as const, key, value })),
  fc.nat().map((at) => ({ kind: 'truncate' as const, at })),
  fc.constant({ kind: 'array' as const }),
  fc
    .constantFrom('category' as const, 'urgency' as const, 'sentiment' as const)
    .map((key) => ({ kind: 'duplicate' as const, key })),
);
type Corruption = typeof corruptionArb extends fc.Arbitrary<infer T> ? T : never;
function corrupt(answer: TriageAnswer, c: Corruption): string {
  if (c.kind === 'drop') {
    const partial: Record<string, unknown> = { ...answer };
    delete partial[c.key];
    return JSON.stringify(partial);
  }
  if (c.kind === 'enum') return JSON.stringify({ ...answer, [c.key]: c.value });
  if (c.kind === 'type') return JSON.stringify({ ...answer, [c.key]: c.value });
  if (c.kind === 'truncate') {
    const text = answerJson(answer);
    return text.slice(0, c.at % text.length);
  }
  if (c.kind === 'array') return JSON.stringify([answer]);
  const values: readonly string[] =
    c.key === 'category' ? CATEGORY_KEYS : c.key === 'urgency' ? URGENCY_KEYS : SENTIMENTS;
  const other = values.find((value) => value !== answer[c.key]);
  return `{"${c.key}":"${other}",${answerJson(answer).slice(1)}`;
}

const groundedField = fc.constantFrom('', 'ORD-48213', 'Maya Patel', '$49.99');
test.prop(
  [
    fc.record({
      enums: enumsArb,
      fields: fc.tuple(groundedField, groundedField, groundedField, groundedField),
      corruption: corruptionArb,
      config: configArb,
    }),
  ],
  settings,
)(
  'a missing key, a value outside the taxonomy, a non-string field, a truncation, an array or a contradicting duplicate enum is invalid_output with no answer, whatever the validity gate (D-07)',
  ({ enums, fields, corruption, config }) => {
    const [order_id, product, customer_name, amount] = fields;
    const answer: TriageAnswer = { ...enums, order_id, product, customer_name, amount };
    const text = corrupt(answer, corruption);
    const cleaned = 'Refund for ORD-48213 from Maya Patel, $49.99';
    expect(parseTriage(text)).toEqual({ ok: false });
    for (const validity of [true, false])
      expect(gate3(text, cleaned, { ...config, gates: { ...config.gates, validity } })).toEqual({
        pass: false,
        reasons: ['invalid_output'],
        answer: null,
      });
  },
);

test.prop([fc.oneof(fc.string(), fc.json(), fc.string({ unit: 'binary' }))], settings)(
  'Gate 3 on any text either returns a taxonomy answer or invalid_output with no answer',
  (text) => {
    const result = gate3(text, 'Refund for ORD-48213', {
      name: 'gates-property',
      retrieval: true,
      gates: { trust: true, vote: true, validity: true },
      shadow: false,
      answerer: 'model',
      route: 'device-first',
    });
    if (result.answer === null) {
      expect(result).toEqual({ pass: false, reasons: ['invalid_output'], answer: null });
      return;
    }
    expect(parseTriage(text)).toEqual({ ok: true, answer: result.answer });
    expect(CATEGORY_KEYS).toContain(result.answer.category);
    expect(URGENCY_KEYS).toContain(result.answer.urgency);
    expect(SENTIMENTS).toContain(result.answer.sentiment);
    for (const key of FIELDS) expect(typeof result.answer[key]).toBe('string');
    expect(result.reasons).toEqual(result.pass ? [] : ['ungrounded_value']);
  },
);

test('the gate properties covered passing and every failing Gate 1 check, demoted-but-agreed votes and every field-value kind', () => {
  expect(seen.gate1Pass).toBeGreaterThan(0);
  expect([...seen.gate1Reasons].sort()).toEqual([...D05_ORDER].sort());
  expect(seen.gate1AllSix).toBeGreaterThan(0);
  expect(seen.demotedButAgreed).toBeGreaterThan(0);
  expect([...seen.kinds].sort()).toEqual(['absent', 'blank', 'empty', 'exact', 'near', 'variant']);
  expect(seen.ungroundedNear).toBeGreaterThan(0);
  expect(seen.groundedNear).toBeGreaterThan(0);
});
