import { describe, expect, test, vi } from 'vitest';
import {
  applyJudgeToken,
  DEBUG_TOKEN_LOG,
  hasJudgeToken,
  isJudgeTokenShape,
  JUDGE_TOKEN_KEY,
  removeJudgeToken,
  saveJudgeToken,
} from './judge-token.ts';

// The judge token (APP-02, D-28, T-03-21): the UI only ever knows whether one is stored. Presence
// is read from the storage's key names alone, so the value never enters UI state, a notice, an
// event or a log.
type KeyOnlyStorage = Pick<Storage, 'length' | 'key' | 'getItem'>;

// A storage whose values can't be read: any read of a value fails the test.
function keysOnly(keys: string[]): KeyOnlyStorage {
  return {
    get length() {
      return keys.length;
    },
    key: (index: number) => keys[index] ?? null,
    getItem: () => {
      throw new Error('the judge token value was read');
    },
  };
}

describe('hasJudgeToken', () => {
  test('the key is ratchet:judge-token', () => {
    expect(JUDGE_TOKEN_KEY).toBe('ratchet:judge-token');
  });

  test('true when the key is stored, from key names alone', () => {
    expect(hasJudgeToken(keysOnly(['pref:x', JUDGE_TOKEN_KEY]))).toBe(true);
  });

  test('false when it is not', () => {
    expect(hasJudgeToken(keysOnly([]))).toBe(false);
    expect(hasJudgeToken(keysOnly(['ratchet:judge-token-old', 'judge-token']))).toBe(false);
  });

  test('false when storage can’t be read at all', () => {
    const blocked = {
      get length(): number {
        throw new DOMException('denied', 'SecurityError');
      },
      key: () => null,
      getItem: () => null,
    };
    expect(hasJudgeToken(blocked)).toBe(false);
    expect(hasJudgeToken(null)).toBe(false);
  });
});

// A made-up judge token, a UUID v4 that no App Check project has ever registered.
const FAKE = '6f1c2a9e-4b7d-4c3a-9e21-7d5b8c0a1f3e';

// A storage that records every call and holds what it was given, so a test can tell a removed key
// from one set to an empty string.
function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const calls: string[] = [];
  return {
    items,
    calls,
    getItem: (key: string) => {
      calls.push(`get ${key}`);
      return items.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      calls.push(`set ${key}`);
      items.set(key, value);
    },
    removeItem: (key: string) => {
      calls.push(`remove ${key}`);
      items.delete(key);
    },
  };
}

describe('the judge token’s shape (T-03-32)', () => {
  test('a UUID v4 is a judge token, in either case', () => {
    expect(isJudgeTokenShape(FAKE)).toBe(true);
    expect(isJudgeTokenShape(FAKE.toUpperCase())).toBe(true);
  });

  test('anything else is not, a UUID with spaces or another version digit included', () => {
    for (const value of [
      '',
      'not-a-token',
      ` ${FAKE}`,
      `${FAKE} `,
      FAKE.replace('-4b7d-', '-4b7d -'),
      FAKE.replace('-4c3a-', '-1c3a-'),
      FAKE.replace('-9e21-', '-7e21-'),
      FAKE.replaceAll('-', ''),
      `${FAKE}0`,
      `{${FAKE}}`,
    ]) {
      expect(isJudgeTokenShape(value), value).toBe(false);
    }
  });
});

describe('saving and removing it (APP-02, D-28)', () => {
  test('a pasted token is saved under the one key, trimmed of what a paste brings around it', () => {
    const storage = memoryStorage();
    expect(saveJudgeToken(`  ${FAKE}\n`, storage)).toBe('saved');
    expect(storage.items.get(JUDGE_TOKEN_KEY)).toBe(FAKE);
  });

  test('a value that isn’t UUID-shaped is refused and nothing is stored', () => {
    const storage = memoryStorage();
    expect(saveJudgeToken('not-a-token', storage)).toBe('invalid');
    expect(storage.calls).toEqual([]);
  });

  test('a browser that won’t store it says so, and the error carries no part of it', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refusing = {
      ...memoryStorage(),
      setItem: () => {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      },
    };
    expect(saveJudgeToken(FAKE, refusing)).toBe('failed');
    expect(saveJudgeToken(FAKE, null)).toBe('failed');
    for (const call of logged.mock.calls) expect(call.join(' ')).not.toContain(FAKE.slice(0, 8));
    logged.mockRestore();
  });

  test('removing deletes the key, never sets it to an empty string', () => {
    const storage = memoryStorage({ [JUDGE_TOKEN_KEY]: FAKE });
    removeJudgeToken(storage);
    expect(storage.items.has(JUDGE_TOKEN_KEY)).toBe(false);
    expect(storage.calls).toEqual([`remove ${JUDGE_TOKEN_KEY}`]);
  });
});

describe('applying it before App Check initializes (research P7)', () => {
  test('with a token stored: the global is set from storage, and the SDK’s own line for it is dropped', () => {
    const target: { FIREBASE_APPCHECK_DEBUG_TOKEN?: string } = {};
    const lines: unknown[][] = [];
    const log = { log: (...args: unknown[]) => void lines.push(args) };
    expect(applyJudgeToken(target, memoryStorage({ [JUDGE_TOKEN_KEY]: FAKE }), log)).toBe(true);
    expect(target.FIREBASE_APPCHECK_DEBUG_TOKEN === FAKE).toBe(true);
    log.log(`${DEBUG_TOKEN_LOG} ${FAKE}`);
    log.log('Ratchet: something else', 2);
    log.log(` ${DEBUG_TOKEN_LOG} not at the start`);
    expect(lines).toEqual([
      ['Ratchet: something else', 2],
      [` ${DEBUG_TOKEN_LOG} not at the start`],
    ]);
    expect(DEBUG_TOKEN_LOG).toBe('Firebase App Check debug token:');
  });

  test('applying twice filters once', () => {
    const lines: unknown[][] = [];
    const log = { log: (...args: unknown[]) => void lines.push(args) };
    const storage = memoryStorage({ [JUDGE_TOKEN_KEY]: FAKE });
    applyJudgeToken({}, storage, log);
    const once = log.log;
    applyJudgeToken({}, storage, log);
    expect(log.log).toBe(once);
    log.log('kept');
    expect(lines).toEqual([['kept']]);
  });

  test('with none stored, or one that isn’t UUID-shaped, it does neither', () => {
    for (const storage of [
      memoryStorage(),
      memoryStorage({ [JUDGE_TOKEN_KEY]: 'tampered' }),
      memoryStorage({ [JUDGE_TOKEN_KEY]: '' }),
      null,
    ]) {
      const target = {};
      const original = () => {};
      const log = { log: original };
      expect(applyJudgeToken(target, storage, log)).toBe(false);
      expect('FIREBASE_APPCHECK_DEBUG_TOKEN' in target).toBe(false);
      expect(log.log).toBe(original);
    }
  });

  test('storage that throws on read applies nothing', () => {
    const target = {};
    const blocked = {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    };
    expect(applyJudgeToken(target, blocked, { log: () => {} })).toBe(false);
    expect('FIREBASE_APPCHECK_DEBUG_TOKEN' in target).toBe(false);
  });
});
