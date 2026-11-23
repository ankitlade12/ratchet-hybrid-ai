// The judge token (APP-02, D-28; T-03-21): a judge's App Check debug token, kept in this browser's
// localStorage under one key. The UI only ever knows whether one is stored, read from the
// storage's key names, so the value never enters UI state, a notice, an event or a log. Plan 03-11
// adds saving, removing and applying it before App Check initializes.

export const JUDGE_TOKEN_KEY = 'ratchet:judge-token';

// Just enough of Storage to list its keys.
export type KeyNames = Pick<Storage, 'length' | 'key'>;

function pageStorage(): KeyNames | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // A page whose storage is blocked throws on access.
    return null;
  }
}

// Whether a judge token is stored. Undefined reads this page's localStorage; null means none.
export function hasJudgeToken(storage: KeyNames | null | undefined = pageStorage()): boolean {
  if (storage === null || storage === undefined) return false;
  try {
    for (let index = 0; index < storage.length; index += 1) {
      if (storage.key(index) === JUDGE_TOKEN_KEY) return true;
    }
  } catch {
    // Storage the browser refuses to list holds no token this page can use.
  }
  return false;
}
