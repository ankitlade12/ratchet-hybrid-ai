import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { cueFires, isUncheckedDowngrade, needsCueCheck, sortsAsHigh } from '../src/core/cue.ts';
import { URGENCY_STATES } from '../src/events.ts';
import { cleanTicket, ticketText } from '../src/prompts/clean.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';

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
