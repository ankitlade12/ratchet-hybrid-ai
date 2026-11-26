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
