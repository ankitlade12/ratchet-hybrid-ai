// Parity for the trust keys the receipt and meter read (D-05, D-06, TRUST-03): production triage and
// urgency keys equal lockVersions (the record page's own, imported here only) for the committed
// lock; the production draft key alone differs, by design, because plan 03-12 freezes the draft
// prompt in its own golden test while the lock's draft group stays unfrozen. A malformed lock is
// refused, and the browser parts never carry a "|" into a key.
import { fc, test as property } from '@fast-check/vitest';
import { DRAFT_GROUP_HASH, versionKey } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import lock from '../../../../packages/router/prompts.lock.json' with { type: 'json' };
import { lockVersions, type PromptsLock } from '../dev/run-plan.ts';
import { browserParts, bundledVersionKeys, productionVersionKeys } from './version-keys.ts';

const ENVS = [
  { teacherModelId: 'gemini-3.8-flash', chromeMajor: '157', browserBrand: 'Google Chrome' },
  { teacherModelId: 'gemini-3.5-flash-lite', chromeMajor: '158', browserBrand: 'Chromium' },
] as const;

const TRIAGE_HASH = lock.groups.triage.hash;

function withTriageHash(hash: unknown) {
  return { ...lock, groups: { ...lock.groups, triage: { ...lock.groups.triage, hash } } };
}

describe('productionVersionKeys', () => {
  test('equals lockVersions for the committed lock, the draft key aside', () => {
    for (const env of ENVS) {
      const reference = lockVersions(lock as PromptsLock, env);
      const keys = productionVersionKeys(lock, env);
      expect(keys.promptVersion).toBe(reference.promptVersion);
      expect(keys.versionKeys.triage).toBe(reference.versionKeys.triage);
      expect(keys.versionKeys.urgency).toBe(reference.versionKeys.urgency);
      expect(bundledVersionKeys(env)).toEqual(keys);
    }
  });

  test('the draft key comes from the draft prompt’s golden hash, never the lock’s unfrozen group (D-05, D-06)', () => {
    expect(lock.groups.draft.hash).toBe('unfrozen');
    for (const env of ENVS) {
      expect(productionVersionKeys(lock, env).versionKeys.draft).toBe(
        versionKey('draft', { ...env, groupHash: DRAFT_GROUP_HASH }),
      );
    }
    // lockVersions keeps the lock's value: only the production draft key differs.
    expect(lockVersions(lock as PromptsLock, ENVS[0]).versionKeys.draft).toContain('|unfrozen|');
  });

  test('the committed lock is the frozen set, its draft frozen in its own golden test', () => {
    const keys = productionVersionKeys(lock, ENVS[0]);
    expect(keys.promptVersion).toBe('p2-2026-11-16');
    expect(keys.versionKeys.triage).toContain(TRIAGE_HASH);
    expect(keys.versionKeys.draft).toContain(`|${DRAFT_GROUP_HASH}|`);
    expect(keys.versionKeys.draft).not.toContain('|unfrozen|');
    // Each field group gets its own key.
    expect(new Set(Object.values(keys.versionKeys)).size).toBe(3);
  });

  test('refuses a lock whose triage hash is not 64 hex characters', () => {
    for (const hash of [
      'abc',
      TRIAGE_HASH.slice(1),
      `${TRIAGE_HASH}0`,
      'g'.repeat(64),
      'unfrozen',
      undefined,
      64,
    ]) {
      expect(() => productionVersionKeys(withTriageHash(hash), ENVS[0])).toThrow(
        /groups\.triage\.hash is missing or malformed/,
      );
    }
    // lockVersions refuses the same locks.
    expect(() => lockVersions(withTriageHash('abc') as PromptsLock, ENVS[0])).toThrow();
  });

  test('refuses a lock with no version', () => {
    expect(() => productionVersionKeys({ ...lock, version: '' }, ENVS[0])).toThrow(
      /version is missing/,
    );
  });
});

describe('browserParts', () => {
  test('reads Google Chrome’s brand and major version from userAgentData', () => {
    expect(
      browserParts({
        userAgentData: {
          brands: [
            { brand: 'Not.A/Brand', version: '99' },
            { brand: 'Chromium', version: '157' },
            { brand: 'Google Chrome', version: '157.0.8103.79' },
          ],
        },
      }),
    ).toEqual({ chromeMajor: '157', browserBrand: 'Google Chrome' });
  });

  test('takes Chromium next, then the first brand that is not a GREASE entry', () => {
    expect(
      browserParts({
        userAgentData: {
          brands: [
            { brand: 'Not A;Brand', version: '8' },
            { brand: 'Microsoft Edge', version: '157' },
            { brand: 'Chromium', version: '157' },
          ],
        },
      }),
    ).toEqual({ chromeMajor: '157', browserBrand: 'Chromium' });
    expect(
      browserParts({
        userAgentData: {
          brands: [
            { brand: ' Not;A Brand', version: '8' },
            { brand: 'Brave', version: '156' },
          ],
        },
      }),
    ).toEqual({ chromeMajor: '156', browserBrand: 'Brave' });
  });

  test('falls back to the user agent string for the major, with the brand unknown', () => {
    expect(
      browserParts({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
      }),
    ).toEqual({ chromeMajor: '157', browserBrand: 'unknown' });
    expect(browserParts({ userAgent: 'Mozilla/5.0 (X11) Gecko/20100101 Firefox/150.0' })).toEqual({
      chromeMajor: 'unknown',
      browserBrand: 'unknown',
    });
    expect(browserParts(undefined)).toEqual({ chromeMajor: 'unknown', browserBrand: 'unknown' });
  });

  property.prop([
    fc.array(fc.record({ brand: fc.string(), version: fc.string() }), { maxLength: 4 }),
    fc.option(fc.string(), { nil: undefined }),
  ])(
    'never returns a part holding "|", so every key it feeds is well formed',
    (brands, userAgent) => {
      const parts = browserParts({
        userAgentData: { brands },
        ...(userAgent === undefined ? {} : { userAgent }),
      });
      expect(parts.chromeMajor).not.toContain('|');
      expect(parts.browserBrand).not.toContain('|');
      expect(parts.chromeMajor).not.toBe('');
      expect(parts.browserBrand).not.toBe('');
      expect(() =>
        productionVersionKeys(lock, { teacherModelId: 'gemini-3.8-flash', ...parts }),
      ).not.toThrow();
    },
  );
});
