import { describe, expect, test } from 'vitest';
import { hasJudgeToken, JUDGE_TOKEN_KEY } from './judge-token.ts';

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
