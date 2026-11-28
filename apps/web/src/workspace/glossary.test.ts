import { describe, expect, test } from 'vitest';
import { GLOSSARY, type GlossaryTerm, glossaryEntry } from './glossary.ts';

// The two terms Phase 5 adds (05-UI-SPEC §19.3): the sample inbox's trust label (§13.5) and the side
// panel's site-access notice (§14). Each is a question on its "?", a title and a body, with {window}
// filled from the policy in force the way every other entry is.
describe('Seeded trust', () => {
  test('answers “What is seeded trust?” in §19.3’s words, with the trust window filled in', () => {
    expect(glossaryEntry('Seeded trust')).toEqual({
      label: 'Seeded trust',
      question: 'What is seeded trust?',
      title: 'Seeded trust.',
      body: 'Part of this trust comes from Ratchet’s sample inbox: matches Gemini Nano earned on synthetic tickets in Ratchet’s recorded replay, not on this device. Trust counts only its last 200 outcomes, so after 200 reviewed tickets that count toward trust, none of the seeded ones remain. Trust is the low end of what Nano’s agreement could be, and n is how many tickets it’s based on.',
    });
  });

  test('fills the window the policy gives, in both places it appears', () => {
    const { body } = glossaryEntry('Seeded trust', { window: '150' });
    expect(body).toContain(
      'Trust counts only its last 150 outcomes, so after 150 reviewed tickets',
    );
    expect(body).not.toContain('200');
  });
});

describe('Site access', () => {
  test('answers “What is site access?” in §19.3’s words', () => {
    expect(glossaryEntry('Site access')).toEqual({
      label: 'Site access',
      question: 'What is site access?',
      title: 'Site access.',
      body: 'Chrome lets you choose which sites an extension may use. When Ratchet may use ratchet-hybrid-ai.web.app, this panel and Ratchet in your tabs share one set of tickets, one example bank and one trust record. When it may not, Chrome keeps the panel’s data apart.',
    });
  });
});

describe('both terms', () => {
  test.each(['Seeded trust', 'Site access'] as const)(
    '%s is in the glossary, leaves no placeholder and names a question',
    (term: GlossaryTerm) => {
      expect(Object.keys(GLOSSARY)).toContain(term);
      const entry = glossaryEntry(term);
      expect(`${entry.title} ${entry.body}`).not.toMatch(/[{}]/);
      expect(entry.question).toMatch(/\?$/);
    },
  );
});

// The replay lab's terms (05-UI-SPEC §19.3), with their values from the replay and the policy.
describe('the replay lab’s terms', () => {
  const LAB_TERMS = [
    'Recorded replay',
    'Learning curve',
    'From ticket 201',
    'Who answered',
    'Local share',
    'Matched the final answer',
    'Wrong on the device',
    'Shown below high, unchecked',
    'Cloud calls',
    'Time to first answer',
    'Time to category',
    'Categories Nano kept missing',
    'Held-out tickets',
    'Prefer on device',
    'Matches the published evaluation',
  ] as const;

  test.each(LAB_TERMS)(
    '%s names a question and, given its values, leaves no placeholder',
    (term) => {
      const entry = glossaryEntry(term, {
        span: 'Nov 21–22, 2026',
        base: '306',
        r: '6',
        s: '8',
        priceDate: 'Nov 21, 2026',
      });
      expect(entry.question).toMatch(/\?$/);
      expect(`${entry.title} ${entry.body}`).not.toMatch(/[{}]/);
    },
  );

  test('fills the cloud calls’ bases from Always cloud’s replay', () => {
    expect(
      glossaryEntry('Cloud calls', { base: '306', r: '6', s: '8', priceDate: 'Nov 21, 2026' }).body,
    ).toBe(
      'Every request a policy sent to Gemini in the cloud: triage, double-checks and urgency checks. Each is compared with Always cloud’s replay of the same tickets: 306 calls for 300 tickets, 6 of them retries after the 8 s deadline. Savings are estimated at Google’s list price on Nov 21, 2026, from typical token counts for each kind of call. They aren’t a bill.',
    );
  });

  test('leaves out a sentence whose values are not known yet, never printing a placeholder', () => {
    const { body } = glossaryEntry('Cloud calls');
    expect(body).toBe(
      'Every request a policy sent to Gemini in the cloud: triage, double-checks and urgency checks. They aren’t a bill.',
    );
    expect(glossaryEntry('Recorded replay').body).not.toMatch(/night of/);
  });

  test('fills the trust needed into the learning curve’s explainer', () => {
    expect(glossaryEntry('Learning curve').body).toContain('once Nano’s trust reaches 90%');
    expect(glossaryEntry('Recorded replay', { span: 'Nov 21–22, 2026' }).body).toMatch(
      /^On the night of Nov 21–22, 2026, Ratchet recorded every answer/,
    );
  });
});
