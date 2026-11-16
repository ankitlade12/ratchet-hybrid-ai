import { type AppCheck, getToken } from 'firebase/app-check';
import { hashPrefix } from '../redact.ts';
import { type CheckOutcome, withTimeout } from '../run.ts';

// D-15 check 3, App Check token reuse, measured only from what getToken returns: the token's hash
// prefix, its JWT iat against the page's load time, and the call's latency. The SDK's own
// IndexedDB database is never opened, listed or read: on a profile that lacks it, opening it
// creates an empty one and breaks the SDK's upgrade. Reuse across surfaces shows as matching
// token hashes in the tab and the panel.

// A token counts as minted before this page loaded only when its iat is more than this far
// before the page's time origin; the margin absorbs skew between Google's clock and this one.
const MINTED_MARGIN_MS = 5_000;
// The SDK hands back its cached token in about 12 ms; fetching one takes about 1 s.
const CACHED_UNDER_MS = 200;

export type TokenDeps = {
  getToken: (appCheck: AppCheck, forceRefresh?: boolean) => Promise<{ token: string }>;
  now: () => number;
};

// The iat claim of a JWT (seconds), or null when the token is not a readable JWT.
export function jwtIssuedAt(token: string): number | null {
  const segments = token.split('.');
  const claims = segments[1];
  if (segments.length !== 3 || claims === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(decodeBase64Url(claims));
    if (typeof parsed !== 'object' || parsed === null || !('iat' in parsed)) return null;
    return typeof parsed.iat === 'number' && Number.isFinite(parsed.iat) ? parsed.iat : null;
  } catch {
    return null;
  }
}

function decodeBase64Url(segment: string): string {
  const binary = atob(segment.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

export function classifyTokenSource({
  iat,
  getTokenMs,
  timeOrigin,
}: {
  iat: number | null;
  getTokenMs: number;
  timeOrigin: number;
}): { mintedBeforeLoad: boolean; fromCache: boolean } {
  const mintedBeforeLoad = iat !== null && iat * 1_000 < timeOrigin - MINTED_MARGIN_MS;
  return { mintedBeforeLoad, fromCache: mintedBeforeLoad && getTokenMs < CACHED_UNDER_MS };
}

// Run first after Firebase starts, so the latency reflects where the token came from rather than
// a fetch another check started. Never forces a refresh: that would always fetch, and spend a
// reCAPTCHA assessment. The raw token is handed back apart, for the redaction guard only.
export async function checkAppCheckToken(
  appCheck: AppCheck,
  timeOrigin: number = performance.timeOrigin,
  deps: TokenDeps = { getToken, now: () => performance.now() },
): Promise<CheckOutcome & { token: string }> {
  const start = deps.now();
  const { token } = await withTimeout(deps.getToken(appCheck, false), 15_000, 'getToken');
  const getTokenMs = Math.round(deps.now() - start);
  const iat = jwtIssuedAt(token);
  return {
    ok: token.length > 0,
    detail: {
      tokenHash: await hashPrefix(token),
      tokenLength: token.length,
      iat,
      getTokenMs,
      ...classifyTokenSource({ iat, getTokenMs, timeOrigin }),
    },
    token,
  };
}
