import { hashPrefix } from '../redact.ts';
import { type CheckOutcome, withTimeout } from '../run.ts';

// The parts of a Firebase user and Auth instance the identity checks read.
export type UserLike = {
  readonly uid: string;
  readonly providerData: readonly { readonly providerId: string }[];
};
export type AuthLike = { authStateReady(): Promise<void>; readonly currentUser: UserLike | null };

// D-15 check 2. Auth restores a persisted user only once authStateReady settles, so the session
// counts as reused only after that. The detail shows the uid as its hash prefix; the raw uid is
// handed back apart, for the page's redaction guard only, and is never rendered (C-15).
export async function checkAnonUid<A extends AuthLike>(
  auth: A,
  signIn: (auth: A) => Promise<{ user: UserLike }>,
): Promise<CheckOutcome & { uid: string }> {
  await withTimeout(auth.authStateReady(), 8_000, 'authStateReady');
  const reusedSession = auth.currentUser !== null;
  const user =
    auth.currentUser ?? (await withTimeout(signIn(auth), 15_000, 'signInAnonymously')).user;
  return {
    ok: true,
    detail: { uidHash: await hashPrefix(user.uid), reusedSession, providers: providerIds(user) },
    uid: user.uid,
  };
}

// The provider IDs joined, or anonymous for a user with none.
export function providerIds(user: UserLike): string {
  const ids = user.providerData.map((provider) => provider.providerId);
  return ids.length > 0 ? ids.join(',') : 'anonymous';
}

export type LinkOutcome = 'completed' | 'not-exercised' | 'failed';

// RED stub: any error is a failed popup (no Pitfall 21 nuance).
export function googleLinkOutcome(code: string): LinkOutcome {
  return code === 'success' ? 'completed' : 'failed';
}

// RED stub: it awaits before opening the popup, which may lose the click's user activation (S12).
export async function checkGoogleLink<U extends UserLike>(
  auth: { readonly currentUser: U | null },
  link: (user: U) => Promise<unknown>,
): Promise<CheckOutcome> {
  const user = auth.currentUser;
  const uidHashBefore = user === null ? null : await hashPrefix(user.uid);
  let code = 'success';
  try {
    if (user !== null) await link(user);
  } catch {
    code = 'failed';
  }
  const outcome = googleLinkOutcome(code);
  return { ok: outcome === 'completed', detail: { code, outcome, uidHashBefore } };
}
