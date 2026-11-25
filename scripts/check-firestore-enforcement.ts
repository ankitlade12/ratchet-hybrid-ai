// The negative check for App Check enforcement on Cloud Firestore (D-21, plan 04-06, T-04-24):
//   node scripts/check-firestore-enforcement.ts
// It signs up one anonymous user over REST with the public web key and the allowed referrer, then
// reads that user's own pointer document, users/{uid}, WITHOUT an App Check token. The document
// doesn't exist yet, so:
//   - 404 means Firestore reached the rules and let the request through: not enforced;
//   - 401 or 403 is enforced only when the refusal is App Check's own: its message names App Check,
//     or the same read WITH an App Check token reaches the rules and finds no document (404), so the
//     deployed rules allow the read and only the token was missing. A rules refusal ("Missing or
//     insufficient permissions.") reads like App Check's, so without that positive control a bare
//     refusal is unknown (review A WR-07). The token comes from this machine's App Check debug token
//     (scripts/lib/appcheck-tokens.ts, the one reader), exchanged in memory;
//   - anything else, or a refusal that names the key, the referrer or the credentials, is unknown.
// Exit 0 only for "enforced". The output is one fixed word or phrase and the HTTP statuses, never a
// body, a token or the user's ID. Run it at least 15 minutes after the console's Enforce click
// (Research Pitfall 8). The anonymous user it makes is left alone: it holds no data.
import { API_KEY, APP_ID, PROJECT_ID } from '../apps/web/src/platform/firebase-config.ts';
import { devTokenFor } from './lib/appcheck-tokens.ts';

export type Enforcement = 'enforced' | 'not enforced' | 'unknown';

// The referrer the browser key allows (scripts/key-referrers.ts): any localhost port.
const REFERRER = 'http://localhost/';
const SIGN_UP = `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${API_KEY}`;
const EXCHANGE = `https://firebaseappcheck.googleapis.com/v1/projects/${PROJECT_ID}/apps/${APP_ID}:exchangeDebugToken?key=${API_KEY}`;
const TIMEOUT_MS = 30_000;

// What a refusal can be about besides App Check: the key, where the request came from, or who sent it.
const NOT_APP_CHECK = /api key|referer|referrer|credential|blocked|quota|billing/i;
// What App Check's own refusal says of itself.
const APP_CHECK = /app check/i;

// `withToken` is the same read's status with a valid App Check token, or null when it wasn't sent.
export function classifyEnforcement(
  status: number,
  message: string,
  withToken: number | null = null,
): Enforcement {
  if (status === 404) return 'not enforced';
  if ((status !== 401 && status !== 403) || NOT_APP_CHECK.test(message)) return 'unknown';
  return APP_CHECK.test(message) || withToken === 404 ? 'enforced' : 'unknown';
}

type Reply = { status: number; message: string; json: unknown };

async function call(url: string, init: RequestInit): Promise<Reply | null> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    const error = (json as { error?: { message?: unknown } } | null)?.error;
    return {
      status: response.status,
      message: typeof error?.message === 'string' ? error.message : '',
      json,
    };
  } catch {
    return null;
  }
}

// An App Check token exchanged from this machine's debug token, or null when there is none or the
// exchange fails. It stays in memory.
async function appCheckToken(): Promise<string | null> {
  const debugToken = devTokenFor(APP_ID);
  if (debugToken === '') return null;
  const exchange = await call(EXCHANGE, {
    method: 'POST',
    headers: { 'content-type': 'application/json', referer: REFERRER },
    body: JSON.stringify({ debugToken }),
  });
  const token = (exchange?.json as { token?: unknown } | null | undefined)?.token;
  return exchange?.status === 200 && typeof token === 'string' ? token : null;
}

async function main(): Promise<number> {
  const signUp = await call(SIGN_UP, {
    method: 'POST',
    headers: { 'content-type': 'application/json', referer: REFERRER },
    body: JSON.stringify({ returnSecureToken: true }),
  });
  const session = signUp?.json as { idToken?: unknown; localId?: unknown } | null | undefined;
  if (
    signUp === null ||
    typeof session?.idToken !== 'string' ||
    typeof session.localId !== 'string'
  ) {
    console.log(`unknown (sign-up status ${signUp?.status ?? 0})`);
    return 1;
  }
  const pointer = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${session.localId}`;
  const headers = {
    authorization: `Bearer ${session.idToken}`,
    'x-goog-api-key': API_KEY,
    referer: REFERRER,
  };
  // No X-Firebase-AppCheck header: that is what the check is about.
  const read = await call(pointer, { headers });
  const status = read?.status ?? 0;
  let verdict = read === null ? 'unknown' : classifyEnforcement(read.status, read.message);
  let control = '';
  // The positive control, sent only when its 404 would decide: the same read with a token, so a
  // rules refusal can't pass for App Check's.
  if (
    read !== null &&
    verdict === 'unknown' &&
    classifyEnforcement(read.status, read.message, 404) === 'enforced'
  ) {
    const token = await appCheckToken();
    const withToken =
      token === null
        ? null
        : ((await call(pointer, { headers: { ...headers, 'x-firebase-appcheck': token } }))
            ?.status ?? 0);
    verdict = classifyEnforcement(read.status, read.message, withToken);
    control =
      withToken === null ? '; no App Check token to compare' : `; with a token ${withToken}`;
  }
  console.log(`${verdict} (status ${status}${control})`);
  return verdict === 'enforced' ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
