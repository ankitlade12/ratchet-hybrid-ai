import { bankEntryFor, type PolicyKey } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { bundledPolicy, resolvePolicy } from '../platform/policy-source.ts';
import { trustNumbers } from '../workspace/trust-numbers.ts';
import {
  BANK_PAGE,
  bankCountLine,
  bankEmptyLine,
  bankRows,
  bankRowTag,
  CHANGE_TEAM_POLICY,
  changePolicyHref,
  clearDialogBody,
  demotedLine,
  excludedReason,
  NO_NANO_TRUST,
  POLICY_FOOTER,
  policyFooter,
  policySentences,
  SAMPLE_INBOX_TAG,
  sampleInboxLine,
  seededNote,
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

  // Cut on characters, not UTF-16 code units, so an emoji at the cut never leaves half of itself, a
  // lone surrogate the page draws as "�" (code review B IN-11).
  test('a snippet is cut on whole characters', () => {
    const text = `${'a'.repeat(239)}😀 and more after it`;
    expect(snippet(text)).toBe(`${'a'.repeat(239)}😀…`);
    // No high surrogate without its low one, and no low one without its high one.
    expect(snippet(text)).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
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
    // At n=0 too, as the draft card says it (§17.3 reserves "learning" for draft trust).
    expect(trustRowText('draft', trustNumbers({ n: 0, agree: 0, bound: 0.1 }, tau, 200), tau)).toBe(
      'Nano’s drafts: learning (n=0)',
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

describe('how Ratchet decides (S5; D-37)', () => {
  const bundled = bundledPolicy();

  test('the bundled defaults read as sentences, each tagged a built-in default', () => {
    const rows = policySentences(bundled.snapshot(), bundled.sources());
    expect(rows.map(({ text, source, help }) => ({ text, source, help }))).toEqual([
      {
        text: 'Trust needed to answer on device: 90%',
        source: 'built-in default',
        help: 'Trust',
      },
      {
        text: 'Trust is based on your last 200 reviewed tickets',
        source: 'built-in default',
        help: 'Trust basis',
      },
      {
        text: 'Cloud double-checks: about 1 in 5 on-device answers',
        source: 'built-in default',
        help: 'Cloud double-check',
      },
      {
        text: 'Nano answers on its own once the example bank holds 3 tickets',
        source: 'built-in default',
        help: 'Example bank',
      },
      {
        text: 'If the cloud takes longer than 8 s, Ratchet shows the on-device answer, unverified',
        source: 'built-in default',
        help: 'Unverified',
      },
      {
        text: 'A draft counts as heavily edited when more than 30% of its words change',
        source: 'built-in default',
        help: null,
      },
      { text: 'Cloud model: Gemini 3.8 Flash', source: 'built-in default', help: null },
      { text: 'On-device answers: allowed', source: 'built-in default', help: null },
    ]);
    expect(POLICY_FOOTER).toBe(
      'Read-only. Ratchet sets these remotely and keeps each within built-in limits.',
    );
  });

  test('the term help is filled with the values in force', () => {
    const rows = policySentences(bundled.snapshot(), bundled.sources());
    expect(rows.find((row) => row.help === 'Trust')?.values).toEqual({ needed: '90%' });
    expect(rows.find((row) => row.help === 'Trust basis')?.values).toEqual({ window: '200' });
    expect(rows.find((row) => row.help === 'Cloud double-check')?.values).toEqual({ x: '5' });
  });

  test('each source tag follows clampParam’s source: set remotely, held at its limit, built-in default', () => {
    const set: Partial<Record<PolicyKey, string>> = {
      trust_tau: '0.925',
      trust_window: '9000',
      shadow_rate: '0.25',
      cloud_model_id: 'gemini-3.5-flash-lite',
      local_routing_kill_switch: 'true',
    };
    const remote = resolvePolicy((key) => set[key]);
    const rows = policySentences(remote.policy, remote.sources);
    const row = (key: string) => rows.find((each) => each.key === key);
    expect(row('trust_tau')).toMatchObject({
      text: 'Trust needed to answer on device: 92.5%',
      source: 'set remotely',
    });
    expect(row('trust_window')).toMatchObject({
      text: 'Trust is based on your last 500 reviewed tickets',
      source: 'held at its limit',
    });
    expect(row('shadow_rate')).toMatchObject({
      text: 'Cloud double-checks: about 1 in 4 on-device answers',
      source: 'set remotely',
    });
    expect(row('cloud_model_id')).toMatchObject({
      text: 'Cloud model: Gemini 3.5 Flash-Lite',
      source: 'set remotely',
    });
    expect(row('local_routing_kill_switch')).toMatchObject({
      text: 'On-device answers: paused by Ratchet’s policy',
      source: 'set remotely',
    });
    expect(row('bank_min_size')?.source).toBe('built-in default');
  });

  test('a value the team’s document sets reads “set by you” for its lead and “set by your team lead” for an agent', () => {
    const sources = {
      ...bundled.sources(),
      trust_tau: 'team',
      shadow_rate: 'team',
      trust_window: 'clamped',
    } as const;
    const policy = { ...bundled.snapshot(), tau: 0.95, shadowRate: 1 / 3, window: 500 };
    const lead = policySentences(policy, sources, 'lead');
    const agent = policySentences(policy, sources, 'agent');
    const tags = (rows: typeof lead) =>
      Object.fromEntries(rows.map((row) => [row.key, row.source]));
    expect(tags(lead)).toMatchObject({
      trust_tau: 'set by you',
      shadow_rate: 'set by you',
      // A team value past a bound is held at it, and says so first.
      trust_window: 'held at its limit',
      bank_min_size: 'built-in default',
    });
    expect(tags(agent)).toMatchObject({
      trust_tau: 'set by your team lead',
      shadow_rate: 'set by your team lead',
      trust_window: 'held at its limit',
    });
    expect(lead[0]?.text).toBe('Trust needed to answer on device: 95%');
    expect(lead[2]?.text).toBe('Cloud double-checks: about 1 in 3 on-device answers');
  });

  test('the footer says who sets the first three: Ratchet, the team’s lead, or you (04-UI-SPEC §14)', () => {
    expect(policyFooter(null)).toEqual({
      text: 'Read-only. Ratchet sets these remotely and keeps each within built-in limits.',
      change: false,
    });
    expect(policyFooter({ name: 'Northwind support', sandbox: false, role: 'agent' })).toEqual({
      text: 'Read-only. Your team lead sets the first three for Northwind support; Ratchet sets the rest remotely and keeps each within built-in limits.',
      change: false,
    });
    for (const team of [
      { name: 'Northwind support', sandbox: false, role: 'lead' as const },
      { name: 'Sandbox', sandbox: true, role: 'lead' as const },
    ]) {
      expect(policyFooter(team)).toEqual({
        text: 'Your team policy sets the first three. Ratchet sets the rest remotely and keeps each within built-in limits.',
        change: true,
      });
    }
    expect(CHANGE_TEAM_POLICY).toBe('Change team policy');
    expect(changePolicyHref('tab')).toBe('/app/dashboard#team-policy');
    expect(changePolicyHref('panel')).toBe('/app/dashboard?surface=panel#team-policy');
  });

  test('no sentence names a model ID, the thinking level or the prompt version', () => {
    const lite: Partial<Record<PolicyKey, string>> = {
      cloud_model_id: 'gemini-3.5-flash-lite',
      prompt_version: 'day0',
    };
    for (const read of [() => undefined, (key: PolicyKey) => lite[key]]) {
      const { policy, sources } = resolvePolicy(read);
      const text = policySentences(policy, sources)
        .map((row) => `${row.text} ${row.source}`)
        .join('\n');
      expect(text).not.toMatch(/gemini-\d|\bLOW\b|thinking|day0|p2-2026|prompt/i);
    }
  });
});

// Ratchet's sample inbox in Settings (D-26, UI-SPEC §12.1, §13.5): S2's rows and note, S3's tags
// and its line.
describe('seeded trust in Settings (§13.5)', () => {
  const tau = 0.9;
  const at = new Date(2026, 10, 25, 10, 0).getTime();
  const seededNumbers = trustNumbers({ n: 167, agree: 160, bound: 0.9309 }, tau, 200);

  test('S2: Triage and Urgency add “· seeded”; Drafts are never seeded', () => {
    expect(trustRowText('triage', seededNumbers, tau, true)).toBe('trusted 93% (n=167) · seeded');
    expect(trustRowText('urgency', seededNumbers, tau, false)).toBe('trusted 93% (n=167)');
    expect(
      trustRowText('draft', trustNumbers({ n: 4, agree: 4, bound: 0.6 }, tau, 200), tau, true),
    ).toBe('Nano’s drafts: learning (n=4)');
  });

  test('S2’s note names both groups, the day it was loaded and the window', () => {
    expect(
      seededNote({ triage: { seeded: 167, n: 167 }, urgency: { seeded: 131, n: 131 } }, at, 200),
    ).toBe(
      'Seeded: 167 of 167 triage outcomes and 131 of 131 urgency outcomes come from Ratchet’s sample inbox, loaded Nov 25, 2026. Trust counts only its last 200 outcomes, so after 200 reviewed tickets that count toward trust, none of these remain.',
    );
  });

  test('S2’s note names only the groups still seeded, and is gone once none are', () => {
    expect(
      seededNote({ triage: { seeded: 0, n: 200 }, urgency: { seeded: 1, n: 131 } }, at, 200),
    ).toBe(
      'Seeded: 1 of 131 urgency outcomes comes from Ratchet’s sample inbox, loaded Nov 25, 2026. Trust counts only its last 200 outcomes, so after 200 reviewed tickets that count toward trust, none of these remain.',
    );
    expect(
      seededNote({ triage: { seeded: 0, n: 200 }, urgency: { seeded: 0, n: 131 } }, at, 200),
    ).toBeNull();
  });

  test('S3: the sample inbox’s rows carry “Sample inbox” in place of their source tag', () => {
    const row = bankEntryFor({
      ticketId: 'R001',
      cleaned: 'Kettle arrived cracked.',
      label: {
        category: 'damaged_item',
        urgency: 'medium',
        sentiment: 'negative',
        order_id: '',
        product: '',
        customer_name: '',
        amount: '',
      },
      source: 'cloud',
      version: 'v1',
      flagged: false,
      at: 10,
    });
    expect(SAMPLE_INBOX_TAG).toBe('Sample inbox');
    expect(bankRowTag(row, new Set(['R001']))).toBe('Sample inbox');
    expect(bankRowTag(row, new Set(['R002']))).toBe('Cloud answer');
    expect(bankRowTag(row, null)).toBe('Cloud answer');
  });

  test('S3: the line says when the sample inbox was loaded and how many of its examples are here', () => {
    expect(sampleInboxLine(at, 300)).toBe(
      'Includes Ratchet’s sample inbox, loaded Nov 25, 2026: 300 examples.',
    );
    expect(sampleInboxLine(at, 1)).toBe(
      'Includes Ratchet’s sample inbox, loaded Nov 25, 2026: 1 example.',
    );
  });
});
