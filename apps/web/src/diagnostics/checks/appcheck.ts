import { type AppCheck, getToken } from 'firebase/app-check';
import type { CheckOutcome } from '../run.ts';

export type TokenDeps = {
  getToken: (appCheck: AppCheck, forceRefresh?: boolean) => Promise<{ token: string }>;
  now: () => number;
};

// RED stub: no claims are read.
export function jwtIssuedAt(_token: string): number | null {
  return null;
}

// RED stub: latency alone, research Pattern 14's first idea, with no iat.
export function classifyTokenSource({
  getTokenMs,
}: {
  iat: number | null;
  getTokenMs: number;
  timeOrigin: number;
}): { mintedBeforeLoad: boolean; fromCache: boolean } {
  return { mintedBeforeLoad: false, fromCache: getTokenMs < 200 };
}

// RED stub with spike 002's App Check step: the token's length only.
export async function checkAppCheckToken(
  appCheck: AppCheck,
  _timeOrigin: number = performance.timeOrigin,
  deps: TokenDeps = { getToken, now: () => performance.now() },
): Promise<CheckOutcome & { token: string }> {
  const { token } = await deps.getToken(appCheck, false);
  return { ok: token.length > 0, detail: { tokenLength: token.length }, token };
}
