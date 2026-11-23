// The judge token (APP-02, D-28; T-03-21, T-03-31, T-03-32): a judge's App Check debug token, kept
// in this browser's localStorage under one key. The UI only ever knows whether one is stored, read
// from the storage's key names, so the value never enters UI state, a notice, an event or a log.
// Settings saves one (UUID v4 only) or removes it, and each reloads the page; the live root applies
// it before App Check initializes.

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

// The line the App Check SDK prints when it starts in debug mode, the token right after it.
export const DEBUG_TOKEN_LOG = 'Firebase App Check debug token:';

export type TokenStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type SaveResult = 'saved' | 'invalid' | 'failed';

// Contract stubs (03-11 Task 3 RED).
export function isJudgeTokenShape(_value: string): boolean {
  return false;
}

export function saveJudgeToken(_pasted: string, _storage?: TokenStorage | null): SaveResult {
  return 'failed';
}

export function removeJudgeToken(_storage?: TokenStorage | null): void {}

export function applyJudgeToken(
  _target?: object,
  _storage?: Pick<Storage, 'getItem'> | null,
  _log?: Pick<Console, 'log'>,
): boolean {
  return false;
}
