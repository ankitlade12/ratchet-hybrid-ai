import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import { classifyError } from '../src/core/classify-error.ts';
import type { CapturedError } from '../src/ports.ts';
import captured from './fixtures/captured-errors.json' with { type: 'json' };

const ctx = { superseded: false, forCheck: false };
const device: CapturedError = { tier: 'device', name: '', message: '' };
const cloud: CapturedError = { tier: 'cloud', name: '', message: '' };
const cases: [number, CapturedError, 'unavailable' | 'bug', string, string, boolean, boolean][] = [
  [0, device, 'unavailable', 'nano_unavailable', 'none', false, false],
  [
    1,
    { ...device, message: 'unable to create a session' },
    'unavailable',
    'nano_unavailable',
    'none',
    true,
    false,
  ],
  [
    2,
    { ...device, message: 'input is too large' },
    'bug',
    'nano_unavailable',
    'none',
    false,
    false,
  ],
  [3, { ...device, name: 'UnknownError' }, 'unavailable', 'nano_unavailable', 'none', true, false],
  [4, { ...device, code: 'nano_missing' }, 'unavailable', 'nano_missing', 'none', false, false],
  [5, { ...device, name: 'QuotaExceededError' }, 'bug', 'nano_unavailable', 'none', false, false],
  [
    6,
    { ...cloud, code: 'fetch-error', status: 429 },
    'unavailable',
    'cloud_unavailable',
    'short',
    true,
    true,
  ],
  [7, { ...cloud, status: 401 }, 'unavailable', 'cloud_unavailable', 'long', true, false],
  [8, { ...cloud, status: 402 }, 'unavailable', 'cloud_unavailable', 'none', false, false],
  [9, { ...cloud, code: 'parse-failed' }, 'unavailable', 'cloud_unavailable', 'short', true, false],
  [
    10,
    { ...cloud, name: 'CloudOutputError', code: 'max-tokens' },
    'unavailable',
    'cloud_unavailable',
    'short',
    true,
    false,
  ],
  [11, cloud, 'unavailable', 'cloud_unavailable', 'short', true, false],
];
test.each(cases)(
  'row %s has its explicit failure policy',
  (row, error, outcome, reason, backoff, retry, shedShadow) => {
    expect(classifyError(error, { ...ctx, superseded: row === 0 })).toEqual({
      row,
      outcome,
      reason,
      backoff,
      retry,
      shedShadow,
      late: row === 0,
      checkFailed: false,
    });
  },
);
test.each(Object.entries(captured.errors))('live captured %s', (key, error) => {
  expect(classifyError({ ...error, tier: 'cloud' }, ctx)).toMatchObject({
    outcome: 'unavailable',
    row: key === 'missingAppCheck' ? 7 : 9,
  });
});
test.each([400, 401, 402, 403, 429, 499, 500, 503])(
  'synthetic SDK status %s (including spend-cap pause)',
  (status) => {
    expect(
      classifyError({ ...cloud, name: 'FirebaseError', code: 'fetch-error', status }, ctx),
    ).toMatchObject({
      row: status === 429 ? 6 : [401, 403].includes(status) ? 7 : 8,
      retry: status !== 402,
      backoff: status === 402 ? 'none' : [401, 403].includes(status) ? 'long' : 'short',
      shedShadow: status === 429,
    });
  },
);
test.each([
  'unable to create a session',
  'kErrorUnknown',
  'kErrorRequestThrottled',
  'kErrorRetryableError',
  'kErrorNonRetryableError',
  'untested language',
  'low quality',
  'exceeded output limits',
  'session has been destroyed',
  'Model execution service is not available',
])('message wins over names: %s', (message) => {
  for (const name of ['UnknownError', 'NotSupportedError', 'QuotaExceededError'])
    expect(
      classifyError({ ...device, name, message: `prefix ${message.toUpperCase()} suffix` }, ctx)
        .row,
    ).toBe(1);
});
test.each([
  'input is too large',
  'remaining available context',
  'not a supported json schema',
  'request is invalid',
  'specified languages are not supported',
])('bug message: %s', (message) => {
  expect(classifyError({ ...device, message }, ctx)).toMatchObject({ row: 2, outcome: 'bug' });
});
test('empty name/message uses fallback; cloud checks fail for rows 6 through 11', () => {
  expect(classifyError(device, ctx)).toMatchObject({ row: 11, reason: 'nano_unavailable' });
  for (const [row, error] of cases.filter(([row]) => row >= 6)) {
    expect(classifyError(error, { ...ctx, forCheck: true })).toMatchObject({
      row,
      checkFailed: true,
    });
  }
});
test.prop([
  fc.record({
    tier: fc.constantFrom('device', 'cloud'),
    name: fc.string(),
    message: fc.string(),
    code: fc.string(),
    status: fc.integer(),
  }),
])(
  'errors never produce agreement, are deterministic, and superseded errors are ignored',
  (error) => {
    const result = classifyError(error, ctx);
    expect(['unavailable', 'bug']).toContain(result.outcome);
    expect(classifyError(error, ctx)).toEqual(result);
    expect(classifyError(error, { superseded: true, forCheck: true })).toMatchObject({
      row: 0,
      late: true,
      checkFailed: false,
    });
  },
);
