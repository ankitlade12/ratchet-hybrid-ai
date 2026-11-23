import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { bankEntryFor } from '../src/core/bank.ts';
import {
  resetNotices,
  type VersionKeyParts,
  versionKey,
  versionKeyParts,
} from '../src/core/version-key.ts';
import { createMemoryExampleStore, createMemoryTrustStore } from '../src/lab/memory-stores.ts';
import type { FieldGroup } from '../src/ports.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';

// Settings' example bank controls in the router's memory stores (BANK-03, D-17, D-18): what the
// web app's IndexedDB stores do in one transaction, these do in memory, so the lab and the app
// agree on what clearing, excluding and resetting leave behind. The lab never calls them.
const LABEL: TriageAnswer = {
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: 'kettle',
  customer_name: '',
  amount: '',
};
const TEXTS = [
  ['T1', 'Kettle arrived cracked along the base'],
  ['T2', 'The kettle arrived cracked and it leaks'],
  ['T3', 'My new kettle arrived with a crack down the side'],
  ['T4', 'Cracked kettle lid on arrival'],
] as const;
const QUERY = 'kettle arrived cracked';

function entry(ticketId: string, cleaned: string) {
  return bankEntryFor({
    ticketId,
    cleaned,
    label: LABEL,
    source: 'agent',
    version: 'v1',
    flagged: false,
    at: 10,
  });
}

async function filledBank() {
  const store = createMemoryExampleStore();
  for (const [id, text] of TEXTS) await store.upsert(entry(id, text));
  await store.recordUse(['T1', 'T2'], true, 'C1');
  return store;
}

describe('clearing the memory example bank (D-18)', () => {
  test('every entry goes, the index starts over empty, and it says how many there were', async () => {
    const store = await filledBank();
    expect(store.retriever().topK(QUERY, 'X')).toHaveLength(3);
    expect(await store.clear()).toBe(4);
    expect(await store.all()).toEqual([]);
    expect(await store.size()).toBe(0);
    expect(await store.byTicketId('T1')).toBeUndefined();
    expect(store.retriever().topK(QUERY, 'X')).toEqual([]);
  });

  test('every contribution ledger goes too: a consumer that counted an example before counts it again', async () => {
    const store = await filledBank();
    await store.clear();
    await store.upsert(entry('T1', TEXTS[0][1]));
    expect(await store.byTicketId('T1')).toMatchObject({ uses: 0, agreeCount: 0 });
    // The same consumer and the same set as before the clear: a kept ledger would see no change.
    await store.recordUse(['T1'], true, 'C1');
    expect(await store.byTicketId('T1')).toMatchObject({ uses: 1, agreeCount: 1 });
  });

  test('the bank works as new after a clear: an upsert indexes again', async () => {
    const store = await filledBank();
    await store.clear();
    await store.upsert(entry('T5', 'Kettle arrived cracked in the box'));
    expect(
      store
        .retriever()
        .topK(QUERY, 'X')
        .map((hit) => hit.ticketId),
    ).toEqual(['T5']);
  });
});

describe('resetting memory trust (D-17)', () => {
  const outcome = { ticketId: 'C1', category: 'damaged_item' as const, agree: true, at: 1 };

  test('one group under one key goes back to n = 0 and a bound of 0.10; other groups and keys keep theirs', async () => {
    const trust = createMemoryTrustStore({ window: 200 });
    const groups: FieldGroup[] = ['triage', 'urgency', 'draft'];
    for (const group of groups) await trust.apply(group, 'now', outcome);
    await trust.apply('triage', 'before', outcome);
    await trust.reset('triage', 'now');
    const reset = await trust.snapshot('triage', 'now');
    expect(reset).toMatchObject({ n: 0, agree: 0, demoted: [] });
    expect(reset.bound).toBeCloseTo(0.1);
    expect(await trust.snapshot('urgency', 'now')).toMatchObject({ n: 1, agree: 1 });
    expect(await trust.snapshot('draft', 'now')).toMatchObject({ n: 1, agree: 1 });
    expect(await trust.snapshot('triage', 'before')).toMatchObject({ n: 1, agree: 1 });
  });

  test('trust after a reset counts from zero', async () => {
    const trust = createMemoryTrustStore({ window: 200 });
    await trust.apply('triage', 'now', outcome);
    await trust.apply('triage', 'now', { ...outcome, ticketId: 'C2', agree: false });
    await trust.reset('triage', 'now');
    expect(await trust.apply('triage', 'now', { ...outcome, ticketId: 'C3' })).toMatchObject({
      n: 1,
      agree: 1,
    });
  });
});

// Re-proving after a version change (D-17, TRUST-03, UI-SPEC W18): each field group's parts at the
// last boot against now. A group whose key changed restarts at n = 0, and the notice names what
// changed.
const PARTS: VersionKeyParts = {
  teacherModelId: 'gemini-3.8-flash',
  groupHash: 'hash-1',
  chromeMajor: '157',
  browserBrand: 'Google Chrome',
};
function allGroups(change: Partial<VersionKeyParts> = {}): Record<FieldGroup, VersionKeyParts> {
  return {
    triage: { ...PARTS, groupHash: 'triage-1', ...change },
    urgency: { ...PARTS, groupHash: 'urgency-1', ...change },
    draft: { ...PARTS, groupHash: 'draft-1', ...change },
  };
}

describe('resetNotices (TRUST-03)', () => {
  test('the first run, with no parts last time, has nothing to tell', () => {
    expect(resetNotices(null, allGroups())).toEqual([]);
  });

  test('nothing changed, nothing to tell', () => {
    expect(resetNotices(allGroups(), allGroups())).toEqual([]);
  });

  test('a new Chrome major restarts all three groups and names the Chrome major', () => {
    expect(resetNotices(allGroups(), allGroups({ chromeMajor: '158' }))).toEqual([
      {
        groups: ['triage', 'urgency', 'draft'],
        changed: ['chromeMajor'],
        values: { chromeMajor: '158' },
      },
    ]);
  });

  test('the draft instructions alone changing restarts only drafts', () => {
    const now = allGroups();
    now.draft = { ...now.draft, groupHash: 'draft-2' };
    expect(resetNotices(allGroups(), now)).toEqual([
      { groups: ['draft'], changed: ['groupHash'], values: { instructions: ['draft'] } },
    ]);
  });

  test('two changed parts join into one notice, in a fixed order', () => {
    const now = allGroups({ teacherModelId: 'gemini-3.5-flash-lite', chromeMajor: '158' });
    expect(resetNotices(allGroups(), now)).toEqual([
      {
        groups: ['triage', 'urgency', 'draft'],
        changed: ['chromeMajor', 'teacherModelId'],
        values: { chromeMajor: '158', teacherModelId: 'gemini-3.5-flash-lite' },
      },
    ]);
  });

  test('a new browser brand and new instructions for two groups', () => {
    const now = allGroups({ browserBrand: 'Chromium' });
    now.triage = { ...now.triage, groupHash: 'triage-2' };
    now.urgency = { ...now.urgency, groupHash: 'urgency-2' };
    expect(resetNotices(allGroups(), now)).toEqual([
      {
        groups: ['triage', 'urgency', 'draft'],
        changed: ['browserBrand', 'groupHash'],
        values: { browserBrand: 'Chromium', instructions: ['triage', 'urgency'] },
      },
    ]);
  });
});

describe('versionKeyParts', () => {
  test('reads back the group and the parts versionKey joined', () => {
    for (const group of ['triage', 'urgency', 'draft'] as const) {
      expect(versionKeyParts(versionKey(group, PARTS))).toEqual({ group, parts: PARTS });
    }
  });

  test('every key versionKey builds reads back exactly', () => {
    const part = fc.string({ maxLength: 12 }).filter((text) => !text.includes('|'));
    fc.assert(
      fc.property(
        fc.constantFrom('triage', 'urgency', 'draft'),
        part,
        part,
        part,
        part,
        (group, teacherModelId, groupHash, chromeMajor, browserBrand) => {
          const parts = { teacherModelId, groupHash, chromeMajor, browserBrand };
          expect(versionKeyParts(versionKey(group, parts))).toEqual({ group, parts });
        },
      ),
      { seed: 4242 },
    );
  });

  test('anything versionKey never builds reads as no key', () => {
    const key = versionKey('triage', PARTS);
    for (const bad of [
      '',
      'triage',
      key.replace('modelVersion-unreported', 'modelVersion-1'),
      key.replace('triage|', 'other|'),
      `${key}|extra`,
    ]) {
      expect(versionKeyParts(bad), bad).toBeNull();
    }
  });
});
