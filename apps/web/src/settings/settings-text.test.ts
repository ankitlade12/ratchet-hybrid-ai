import { bankEntryFor } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { trustNumbers } from '../workspace/trust-numbers.ts';
import {
  BANK_PAGE,
  bankCountLine,
  bankEmptyLine,
  bankRows,
  clearDialogBody,
  demotedLine,
  excludedReason,
  NO_NANO_TRUST,
  snippet,
  sourceTag,
  trustRowText,
  usageLine,
  versionLine,
} from './settings-text.ts';

// Settings' words (UI-SPEC §13 S2 and S3, §17.4, §17.5): counts carry their plural, zero results
// read "observed 0 … in n", and nothing internal reaches the screen.
describe('the example bank card (S3)', () => {
  test('the count line and the empty line', () => {
    expect(bankCountLine(42, 3)).toBe('42 examples on this device · 3 excluded');
    expect(bankCountLine(1, 0)).toBe('1 example on this device · 0 excluded');
    expect(bankCountLine(1204, 0)).toBe('1,204 examples on this device · 0 excluded');
    expect(bankEmptyLine(3)).toBe(
      'The example bank is empty. Tickets join it when you confirm, correct or copy them. Nano needs 3 before it can answer on its own.',
    );
  });

  test('the dialog’s body names how many examples it deletes', () => {
    expect(clearDialogBody(4)).toMatch(/^This deletes all 4 examples in this browser and resets/);
    expect(clearDialogBody(1)).toMatch(/^This deletes the 1 example in this browser and resets/);
  });

  test('rows come newest first, by when each joined, 50 to a page', () => {
    const rows = [
      { ticketId: 'a', createdAt: 1 },
      { ticketId: 'c', createdAt: 3 },
      { ticketId: 'b', createdAt: 3 },
      { ticketId: 'd', createdAt: 2 },
    ];
    expect(bankRows(rows).map((row) => row.ticketId)).toEqual(['b', 'c', 'd', 'a']);
    expect(BANK_PAGE).toBe(50);
  });

  test('each source has its tag', () => {
    expect(sourceTag('agent')).toBe('Your correction');
    expect(sourceTag('cloud')).toBe('Cloud answer');
    expect(sourceTag('device')).toBe('Nano’s answer, confirmed');
  });

  test('how often Nano used it, and how often that agreed', () => {
    expect(usageLine({ uses: 0, agreeCount: 0 })).toBe('not used yet');
    expect(usageLine({ uses: 6, agreeCount: 5 })).toBe('used 6 times · 5 of 6 agreed');
    expect(usageLine({ uses: 1, agreeCount: 1 })).toBe('used 1 time · 1 of 1 agreed');
    expect(usageLine({ uses: 4, agreeCount: 0 })).toBe('observed 0 agreements in 4 uses');
    expect(usageLine({ uses: 1, agreeCount: 0 })).toBe('observed 0 agreements in 1 use');
  });

  test('an excluded row says why: by you, after disagreements, or instruction-like text', () => {
    expect(excludedReason({ agreeCount: 0, disagreeCount: 0 }, true)).toBe('by you');
    // The agent's choice comes first, even when the counts would have excluded it too.
    expect(excludedReason({ agreeCount: 0, disagreeCount: 3 }, true)).toBe('by you');
    expect(excludedReason({ agreeCount: 2, disagreeCount: 3 }, false)).toBe(
      'after 3 disagreements',
    );
    expect(excludedReason({ agreeCount: 0, disagreeCount: 0 }, false)).toBe(
      'instruction-like text',
    );
  });

  test('a snippet keeps the example’s lines, subject first, cut long before 2 lines can hold it', () => {
    expect(snippet('Kettle  arrived\n\n  cracked\t\tagain ')).toBe('Kettle arrived\ncracked again');
    const long = snippet(`${'word '.repeat(200)}end`);
    expect(long.length).toBeLessThanOrEqual(241);
    expect(long.endsWith('…')).toBe(true);
  });

  test('a bank entry built by the router reads through every row helper', () => {
    const entry = bankEntryFor({
      ticketId: 'T1',
      cleaned: 'Refund coat',
      label: {
        category: 'refund_request',
        urgency: 'low',
        sentiment: 'neutral',
        order_id: '',
        product: 'coat',
        customer_name: '',
        amount: '',
      },
      source: 'device',
      version: 'v1',
      flagged: false,
      at: 1,
    });
    expect([sourceTag(entry.source), usageLine(entry), snippet(entry.inputText)]).toEqual([
      'Nano’s answer, confirmed',
      'not used yet',
      'Refund coat',
    ]);
  });
});

describe('the trust card (S2)', () => {
  const tau = 0.9;
  test('triage and urgency read as the receipt does: trusted, practicing, or no practice yet', () => {
    expect(
      trustRowText('triage', trustNumbers({ n: 180, agree: 176, bound: 0.96 }, tau, 200), tau),
    ).toBe('trusted 96% (n=180)');
    expect(
      trustRowText('urgency', trustNumbers({ n: 9, agree: 9, bound: 0.72 }, tau, 200), tau),
    ).toBe('practicing: 72% of 90% (n=9)');
    expect(
      trustRowText('triage', trustNumbers({ n: 0, agree: 0, bound: 0.1 }, tau, 200), tau),
    ).toBe('no practice yet (n=0)');
  });

  test('drafts read as learning until trusted', () => {
    expect(trustRowText('draft', trustNumbers({ n: 4, agree: 4, bound: 0.6 }, tau, 200), tau)).toBe(
      'Nano’s drafts: learning (n=4)',
    );
    expect(trustRowText('draft', trustNumbers({ n: 0, agree: 0, bound: 0.1 }, tau, 200), tau)).toBe(
      'no practice yet (n=0)',
    );
    expect(
      trustRowText('draft', trustNumbers({ n: 120, agree: 119, bound: 0.95 }, tau, 200), tau),
    ).toBe('trusted 95% (n=120)');
  });

  test('the categories in the cloud for now, when there are any', () => {
    expect(demotedLine([])).toBeNull();
    expect(demotedLine(['billing_charge', 'warranty_claim'])).toBe(
      'In the cloud for now: Billing charge, Warranty claim. Each returns after Nano matches 10 in a row.',
    );
  });

  test('the version line names this browser and the cloud model by name, never by ID', () => {
    expect(
      versionLine({
        chromeMajor: '157',
        browserBrand: 'Google Chrome',
        teacherModelId: 'gemini-3.8-flash',
      }),
    ).toBe(
      'Trust is measured separately for each Chrome version, cloud model and version of Ratchet’s instructions. Now: Chrome 157 on Google Chrome · Gemini 3.8 Flash.',
    );
    expect(
      versionLine({ chromeMajor: '158', browserBrand: 'unknown', teacherModelId: 'x-model' }),
    ).toBe(
      'Trust is measured separately for each Chrome version, cloud model and version of Ratchet’s instructions. Now: Chrome 158 · the cloud model.',
    );
  });

  test('without Nano there is no on-device trust to show', () => {
    expect(NO_NANO_TRUST).toBe(
      'Nano isn’t available in this browser, so there’s no on-device trust to show.',
    );
  });
});
