import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type Bumps,
  buildLock,
  checkLock,
  FROZEN,
  type FrozenItems,
  goldenParts,
  type PromptsLock,
} from '../scripts/freeze.ts';
import { SCHEMA_VERSIONS } from '../src/prompts/schema.ts';
import { canonicalJson, sha256Hex } from '../src/recording.ts';

// The golden test that guards the Monday-evening freeze (D-28, LAB-02). Tonight's recordings are
// keyed to these prompts, so a frozen item may change only together with its group's version,
// which re-keys that group and means re-recording it.
const LOCK = new URL('../prompts.lock.json', import.meta.url);
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const HEX = /^[a-f0-9]{64}$/;
const BUMP_HINT =
  'A frozen item changed without a version bump. Bump SCHEMA_VERSIONS.<group>, run `node packages/router/scripts/freeze.ts --write --bump <group>=<version>`, and re-record that group (D-28).';
const FROZEN_AT = '2026-11-16T22:00:00.000Z';
const LATER = '2026-11-17T09:00:00.000Z';

const PARTS = {
  triage: [
    'systemPrompt',
    'deviceSchema',
    'exampleFormat',
    'zeroShot',
    'cloudPrompt',
    'delimiter',
    'cleaner',
    'bm25',
    'fit',
    'injection',
    'schemaVersion',
    'cloudOptions',
  ],
  urgency: ['systemPrompt', 'schema', 'cuePrompt', 'cueLexicon', 'cleaner', 'schemaVersion'],
};
const CONSTANTS = [
  'MIN_DWELL_MS',
  'TRIAGE_WATCHDOG_MS',
  'AUTO_EXCLUDE_MIN',
  'AUTO_EXCLUDE_RATIO',
  'RING_CAP',
  'RECOVERY_STREAK',
  'DEDUP_THRESHOLD',
  'trust_window',
  'trust_tau',
];

// The existence assertion comes first, so a missing lock fails on it, never on ENOENT.
function committedLock(): PromptsLock {
  expect(existsSync(LOCK), 'packages/router/prompts.lock.json holds the committed freeze').toBe(
    true,
  );
  return JSON.parse(readFileSync(LOCK, 'utf8')) as PromptsLock;
}

describe('the committed freeze (D-28)', () => {
  it('exists and matches the golden renders, so no frozen item changed without a bump', async () => {
    const lock = committedLock();
    expect(await checkLock(lock, await goldenParts()), BUMP_HINT).toEqual([]);
  });

  it('has the shape the record page reads and the stamps copy', async () => {
    const lock = committedLock();
    expect(Object.keys(lock)).toEqual(['version', 'frozenAt', 'groups', 'constants', 'lockHash']);
    expect(lock.version).toBe('p2-2026-11-16');
    expect(Number.isNaN(Date.parse(lock.frozenAt))).toBe(false);
    expect(Object.keys(lock.groups)).toEqual(['triage', 'urgency', 'draft']);
    for (const group of ['triage', 'urgency'] as const) {
      expect(lock.groups[group].hash).toMatch(HEX);
      expect(lock.groups[group].hash).toBe(
        await sha256Hex(canonicalJson(lock.groups[group].parts)),
      );
    }
    expect(lock.groups.draft).toEqual({ version: 'unfrozen', parts: {}, hash: 'unfrozen' });
    const { lockHash, ...body } = lock;
    expect(lockHash).toMatch(HEX);
    expect(lockHash).toBe(await sha256Hex(canonicalJson(body)));
  });

  it("keeps SCHEMA_VERSIONS equal to the lock's schema versions, so a bump re-keys recordings", async () => {
    const lock = committedLock();
    expect(lock.groups.triage.version).toBe(SCHEMA_VERSIONS.triage);
    expect(lock.groups.urgency.version).toBe(SCHEMA_VERSIONS.urgency);
    expect(lock.groups.triage.parts.schemaVersion).toBe(await sha256Hex(SCHEMA_VERSIONS.triage));
    expect(lock.groups.urgency.parts.schemaVersion).toBe(await sha256Hex(SCHEMA_VERSIONS.urgency));
  });
});

describe('goldenParts', () => {
  it('renders the planned parts as sha256 hex, the draft group unfrozen, and the constants', async () => {
    const golden = await goldenParts();
    for (const group of ['triage', 'urgency'] as const) {
      expect(Object.keys(golden.groups[group].parts)).toEqual(PARTS[group]);
      for (const value of Object.values(golden.groups[group].parts)) expect(value).toMatch(HEX);
    }
    expect(golden.groups.draft).toEqual({ version: 'unfrozen', parts: {} });
    expect(Object.keys(golden.constants)).toEqual(CONSTANTS);
    for (const value of Object.values(golden.constants)) expect(Number.isFinite(value)).toBe(true);
  });

  it('returns the same hex values on every call and in a fresh Node process', async () => {
    const first = await goldenParts();
    expect(await goldenParts()).toEqual(first);
    // Plain Node type stripping, not Vitest's transpiler: the renders, never function source.
    const script = [
      "const { goldenParts } = await import('./packages/router/scripts/freeze.ts');",
      'process.stdout.write(JSON.stringify(await goldenParts()));',
    ].join('\n');
    const fresh = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(JSON.parse(fresh)).toEqual(first);
  });

  it('changes exactly the matching part when one frozen item changes, and checkLock names it', async () => {
    const lock = await buildLock(null, await goldenParts(), { frozenAt: FROZEN_AT });
    const changes: [string, Partial<FrozenItems>, string[]][] = [
      [
        'one character of SYSTEM_PROMPT_TRIAGE',
        { systemPromptTriage: FROZEN.systemPromptTriage.replace('triage', 'triagE') },
        ['triage.systemPrompt'],
      ],
      [
        'one STOP word',
        { stopWords: new Set([...FROZEN.stopWords].map((w) => (w === 'please' ? 'pleaze' : w))) },
        ['triage.bm25'],
      ],
      [
        'one cue regex character',
        {
          cueLexicon: new RegExp(
            FROZEN.cueLexicon.source.replace('tomorrow', 'tomorrov'),
            FROZEN.cueLexicon.flags,
          ),
        },
        ['urgency.cueLexicon'],
      ],
      [
        'one cleaner rule (no blank line kept)',
        { cleanTicket: (text: string) => FROZEN.cleanTicket(text).replaceAll('\n\n', '\n') },
        ['triage.cleaner', 'urgency.cleaner'],
      ],
      [
        'one tunable constant',
        { constants: { ...FROZEN.constants, RING_CAP: 501 } },
        ['constants.RING_CAP'],
      ],
    ];
    for (const [what, change, parts] of changes) {
      expect(await checkLock(lock, await goldenParts({ ...FROZEN, ...change })), what).toEqual(
        parts,
      );
    }
  });
});

describe('checkLock', () => {
  it('flags a hand-edited lock: the part, its group hash and the lockHash', async () => {
    const golden = await goldenParts();
    const edited = structuredClone(await buildLock(null, golden, { frozenAt: FROZEN_AT }));
    edited.groups.triage.parts.fit = '0'.repeat(64);
    expect(await checkLock(edited, golden)).toEqual(['triage.fit', 'triage.hash', 'lockHash']);
  });
});

describe('buildLock', () => {
  it('returns the committed lock unchanged when nothing changed', async () => {
    const golden = await goldenParts();
    const lock = await buildLock(null, golden, { frozenAt: FROZEN_AT });
    expect(lock.version).toBe('p2-2026-11-16');
    expect(await checkLock(lock, golden)).toEqual([]);
    expect(await buildLock(lock, golden, { frozenAt: LATER })).toEqual(lock);
  });

  it('refuses a changed group unless --bump names its new schema version, and keeps the other groups', async () => {
    const lock = await buildLock(null, await goldenParts(), { frozenAt: FROZEN_AT });
    const changed = await goldenParts({
      ...FROZEN,
      systemPromptTriage: `${FROZEN.systemPromptTriage} `,
      schemaVersions: { ...FROZEN.schemaVersions, triage: 'triage-2' },
    });
    const write = (bumps?: Bumps) => buildLock(lock, changed, { frozenAt: LATER, bumps });
    await expect(write()).rejects.toThrow(/changed: triage\.systemPrompt/);
    await expect(write({ triage: 'triage-1' })).rejects.toThrow(/is the committed triage version/);
    await expect(write({ triage: 'triage-3' })).rejects.toThrow(
      /SCHEMA_VERSIONS\.triage is triage-2/,
    );
    await expect(write({ triage: 'triage-2', urgency: 'urgency-2' })).rejects.toThrow(
      /urgency did not change/,
    );
    const bumped = await write({ triage: 'triage-2' });
    expect(bumped.groups.triage.version).toBe('triage-2');
    expect(bumped.groups.urgency).toEqual(lock.groups.urgency);
    expect(bumped.groups.draft).toEqual(lock.groups.draft);
    expect(bumped.version).toBe(lock.version);
    expect(bumped.frozenAt).toBe(LATER);
    expect(await checkLock(bumped, changed)).toEqual([]);
  });

  it('refuses a changed constant unless --bump constants names a new lock version', async () => {
    const lock = await buildLock(null, await goldenParts(), { frozenAt: FROZEN_AT });
    const changed = await goldenParts({
      ...FROZEN,
      constants: { ...FROZEN.constants, RING_CAP: 501 },
    });
    const write = (bumps?: Bumps) => buildLock(lock, changed, { frozenAt: LATER, bumps });
    await expect(write()).rejects.toThrow(/changed: constants\.RING_CAP/);
    await expect(write({ constants: lock.version })).rejects.toThrow(
      /is the committed lock version/,
    );
    const bumped = await write({ constants: 'p2-2026-11-17' });
    expect(bumped.version).toBe('p2-2026-11-17');
    expect(bumped.groups).toEqual(lock.groups);
    expect(await checkLock(bumped, changed)).toEqual([]);
  });
});
