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

// A UUID v4, as the Firebase console's App Check debug tokens are (research P7).
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isJudgeTokenShape(value: string): boolean {
  return UUID_V4.test(value);
}

function tokenStorage(): TokenStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

// Keeps a pasted token, without the whitespace a paste brings around it, when it is UUID-shaped:
// 'invalid' stores nothing, and 'failed' means this browser refused to store it. Nothing is
// logged: an error here could carry the value.
export function saveJudgeToken(
  pasted: string,
  storage: TokenStorage | null = tokenStorage(),
): SaveResult {
  const token = pasted.trim();
  if (!isJudgeTokenShape(token)) return 'invalid';
  if (storage === null) return 'failed';
  try {
    storage.setItem(JUDGE_TOKEN_KEY, token);
    return 'saved';
  } catch {
    return 'failed';
  }
}

// Removes the key itself. Never writes an empty string: the App Check SDK reads any string as a
// token, and the debug-token gate refuses a literal assignment.
export function removeJudgeToken(storage: TokenStorage | null = tokenStorage()): void {
  try {
    storage?.removeItem(JUDGE_TOKEN_KEY);
  } catch {
    // Storage the browser refuses holds no token this page can use.
  }
}

type DebugTokenGlobal = { FIREBASE_APPCHECK_DEBUG_TOKEN?: string };
const FILTERED = Symbol.for('ratchet:debug-token-log-filter');

// The App Check SDK prints the debug token in debug mode (research P7); this drops that one line
// and passes every other through. Installed once.
function dropDebugTokenLine(log: Pick<Console, 'log'>): void {
  const original = log.log;
  if ((original as { [FILTERED]?: true })[FILTERED] === true) return;
  log.log = Object.assign(
    (...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].startsWith(DEBUG_TOKEN_LOG)) return;
      original.apply(log, args);
    },
    { [FILTERED]: true as const },
  );
}

// The live root calls this before App Check initializes: the SDK reads the global once, at its
// first initializeAppCheck. With a UUID-shaped token stored, the global is set from storage and the
// SDK's line naming it is dropped; with none, or a value that isn't one, it does neither. The
// value goes only to the SDK.
export function applyJudgeToken(
  target: object = globalThis,
  storage: Pick<Storage, 'getItem'> | null = tokenStorage(),
  log: Pick<Console, 'log'> = console,
): boolean {
  let token: string | null;
  try {
    token = storage?.getItem(JUDGE_TOKEN_KEY) ?? null;
  } catch {
    token = null;
  }
  if (token === null || !isJudgeTokenShape(token)) return false;
  dropDebugTokenLine(log);
  (target as DebugTokenGlobal).FIREBASE_APPCHECK_DEBUG_TOKEN = token;
  return true;
}
