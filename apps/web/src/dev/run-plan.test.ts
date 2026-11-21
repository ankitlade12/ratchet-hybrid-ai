import {
  cleanTicket,
  cloudTriageRequest,
  cueCheckRequest,
  LAB_POLICY,
  sha256Hex,
  ticketText,
} from '@ratchet/router';
import { describe, expect, it } from 'vitest';
import {
  cloudBucket,
  cloudRequestsFor,
  cloudRetryDelay,
  cueTargets,
  failureStop,
  LAB_SEED,
  lockVersions,
  nextRun,
  type PromptsLock,
  RUN_ORDER,
  runSpec,
  SHUFFLE_SEED,
  shuffleIds,
  smokeIds,
  stuckStop,
} from './run-plan.ts';

const tickets = [
  { id: 'R001', subject: 'Question', body: 'Synthetic product question' },
  { id: 'R002', subject: 'Invoice', body: 'Synthetic invoice question' },
  { id: 'R003', subject: 'Delivery', body: 'Synthetic gift needed tomorrow' },
];
const env = { teacherModelId: 'fake', chromeMajor: '157', browserBrand: 'Chrome' };
const lock: PromptsLock = {
  version: 'test-version',
  frozenAt: '',
  constants: {},
  lockHash: 'a'.repeat(64),
  groups: {
    triage: { version: 't', parts: {}, hash: 'b'.repeat(64) },
    urgency: { version: 'u', parts: {}, hash: 'c'.repeat(64) },
    draft: { version: 'unfrozen', parts: {}, hash: 'unfrozen' },
  },
};
it('defines the seven priority runs and separate smoke runs', () => {
  expect(RUN_ORDER).toEqual([
    'stream',
    'cloud',
    'frozen',
    'zeroshot',
    'shuffled',
    'stream-repeat',
    'inattentive',
  ]);
  expect(runSpec('inattentive')).toMatchObject({ cloud: 'recorded', policy: 'inattentive' });
  expect(runSpec('cloud')).toMatchObject({ device: 'none', order: 'all' });
  expect(runSpec('zeroshot').policy).toBe('firebase-default');
  expect(runSpec('frozen').order).toBe('frozen');
  expect(runSpec('smoke')).toEqual({
    policy: 'ratchet',
    order: 'smoke',
    device: 'live',
    cloud: 'off',
  });
  expect(runSpec('smoke-cloud')).toMatchObject({ order: 'smoke', cloud: 'live' });
  expect(LAB_SEED).toBe(20261116);
});
it('shuffles reproducibly without changing membership or the input', () => {
  const ids = Array.from({ length: 50 }, (_, i) => String(i));
  const shuffled = shuffleIds(ids, SHUFFLE_SEED);
  expect(shuffled).toEqual(shuffleIds(ids, SHUFFLE_SEED));
  expect(shuffled).not.toEqual(ids);
  expect([...shuffled].sort()).toEqual([...ids].sort());
});
it('skips stopped, complete and cloud-blocked runs but continues independent runs', () => {
  const stopped = { complete: false, stopped: '403 x3' };
  expect(nextRun({ cloud: stopped }, ['cloud', 'inattentive', 'zeroshot'])).toBe('zeroshot');
  expect(nextRun({ stream: stopped })).toBe('cloud');
  expect(nextRun({ cloud: stopped }, ['cloud', 'inattentive'])).toBeNull();
  expect(nextRun({ stream: { complete: true, stopped: null } }, ['stream'])).toBeNull();
});
it('bounds failure messages and detects exactly the third unchanged start', () => {
  expect(failureStop(new TypeError('Failed to fetch'))).toBe('error TypeError: Failed to fetch');
  expect(failureStop('failure')).toBe('error Error: failure');
  expect(failureStop('x'.repeat(500))).toBe(`error Error: ${'x'.repeat(200)}`);
  expect(stuckStop([], 41, 300)).toBeNull();
  expect(stuckStop([{ at: '', done: 41 }], 41, 300)).toBeNull();
  expect(
    stuckStop(
      [
        { at: '', done: 40 },
        { at: '', done: 41 },
      ],
      41,
      300,
    ),
  ).toBeNull();
  expect(
    stuckStop(
      [
        { at: '', done: 41 },
        { at: '', done: 41 },
      ],
      41,
      300,
    ),
  ).toBe('no progress after 3 starts at 41/300');
});
it('requires frozen group hashes and uses unfrozen versions only without a lock', () => {
  const versions = lockVersions(lock, env);
  expect(versions.promptVersion).toBe('test-version');
  expect(versions.versionKeys.triage).toContain('b'.repeat(64));
  expect(versions.versionKeys.draft).toContain('unfrozen');
  expect(
    Object.values(lockVersions(null, env).versionKeys).every((key) => key.includes('unfrozen')),
  ).toBe(true);
  expect(() =>
    lockVersions(
      { ...lock, groups: { ...lock.groups, urgency: undefined } } as unknown as PromptsLock,
      env,
    ),
  ).toThrow('groups.urgency');
  expect(() =>
    lockVersions(
      { ...lock, groups: { ...lock.groups, triage: { ...lock.groups.triage, hash: 'invalid' } } },
      env,
    ),
  ).toThrow('groups.triage.hash');
});
describe('bounded cloud retries', () => {
  for (const shape of [
    { status: 429 },
    { status: 503 },
    { code: 'fetch-error' },
    { name: 'AbortError' },
    { name: 'TimeoutError' },
  ]) {
    it(`backs off transient ${JSON.stringify(shape)}`, () => {
      const error = { tier: 'cloud' as const, name: 'Error', message: '', ...shape };
      expect([1, 2, 3, 4].map((attempt) => cloudRetryDelay(error, attempt))).toEqual([
        2000,
        4000,
        8000,
        null,
      ]);
    });
  }
  for (const status of [400, 401, 402, 403])
    it(`never retries HTTP ${status}`, () => {
      expect(
        cloudRetryDelay({ tier: 'cloud', name: 'AbortError', message: '', status }, 1),
      ).toBeNull();
    });
  it('does not retry response errors', () =>
    expect(
      cloudRetryDelay({ tier: 'cloud', name: 'Error', code: 'response-error', message: '' }, 1),
    ).toBeNull());
});
it('uses the router builders and chooses the smoke cue ticket', async () => {
  expect(smokeIds(tickets)).toEqual(['R001', 'R002', 'R003']);
  expect(cueTargets(tickets)).toEqual([tickets[2]]);
  for (const ticket of tickets) {
    const cleaned = cleanTicket(ticketText(ticket.subject, ticket.body));
    const expected = [await cloudTriageRequest(ticket.id, cleaned, LAB_POLICY, sha256Hex)];
    if (ticket.id === 'R003')
      expected.push(await cueCheckRequest(ticket.id, cleaned, LAB_POLICY, sha256Hex));
    expect(await cloudRequestsFor(ticket, LAB_POLICY, sha256Hex)).toEqual(expected);
  }
});
it('spaces concurrent bucket admissions at 80/minute and aborts queued work', async () => {
  const delays: number[] = [];
  const take = cloudBucket(
    () => 1000,
    async (ms) => {
      delays.push(ms);
    },
  );
  await Promise.all(Array.from({ length: 4 }, () => take()));
  expect(delays).toEqual([0, 750, 1500, 2250]);
  const abort = new AbortController();
  abort.abort(new Error('stopped'));
  await expect(take(abort.signal)).rejects.toThrow('stopped');
});
