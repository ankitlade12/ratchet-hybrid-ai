import { GoogleAuthProvider, linkWithPopup, type User, type UserCredential } from 'firebase/auth';
import { hashPrefix } from '../redact.ts';
import { type CheckOutcome, errorCode, withTimeout } from '../run.ts';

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

// What a google-link code says about the popup, for D-19. Every code has a stated meaning:
// - completed: the popup round trip finished. auth/credential-already-in-use proves that too: it
//   comes back from the popup when this page's anonymous user differs from the one the Google
//   account was linked to in an earlier run (Pitfall 21).
// - not-exercised: no popup opened, because this user is already linked or there is no user. It
//   says nothing about the popup and is never a failure.
// - failed: any other code; the popup did not work.
export function googleLinkOutcome(code: string): LinkOutcome {
  if (code === 'success' || code === 'auth/credential-already-in-use') return 'completed';
  if (code === 'auth/provider-already-linked' || code === 'no-user') return 'not-exercised';
  return 'failed';
}

// The production link: Google through Firebase's popup flow, upgrading the anonymous user in
// place. It never signs in afresh (that would replace the anonymous user), never redirects, and
// never runs in the extension (D-19).
export function linkGoogleWithPopup(user: User): Promise<UserCredential> {
  return linkWithPopup(user, new GoogleAuthProvider());
}

// D-15 check 4. The link is the first call, before any await, so the popup keeps the click's
// user activation (S12); auth.currentUser is already resolved by the anon-uid check. With no
// user it records no-user and opens nothing, a defensive path only: the page keeps the button
// disabled until anon-uid has finished with a current user.
export async function checkGoogleLink<U extends UserLike>(
  auth: { readonly currentUser: U | null },
  link: (user: U) => Promise<unknown>,
): Promise<CheckOutcome> {
  const user = auth.currentUser;
  if (user === null) return linkResult('no-user', null, null, null);
  let code = 'success';
  try {
    await withTimeout(link(user), 120_000, 'google-link');
  } catch (error) {
    code = errorCode(error);
  }
  const after = auth.currentUser;
  return linkResult(
    code,
    await hashPrefix(user.uid),
    after === null ? null : await hashPrefix(after.uid),
    after === null ? null : providerIds(after),
  );
}

function linkResult(
  code: string,
  uidHashBefore: string | null,
  uidHashAfter: string | null,
  providers: string | null,
): CheckOutcome {
  const outcome = googleLinkOutcome(code);
  return {
    ok: outcome === 'completed',
    detail: { code, outcome, uidHashBefore, uidHashAfter, providers },
  };
}
