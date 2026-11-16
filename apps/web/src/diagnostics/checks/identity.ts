import type { CheckOutcome } from '../run.ts';

// The parts of a Firebase user and Auth instance the identity checks read.
export type UserLike = {
  readonly uid: string;
  readonly providerData: readonly { readonly providerId: string }[];
};
export type AuthLike = { authStateReady(): Promise<void>; readonly currentUser: UserLike | null };

// RED stub with spike 002's behavior: the detail shows the start of the uid (C-15).
export async function checkAnonUid<A extends AuthLike>(
  auth: A,
  signIn: (auth: A) => Promise<{ user: UserLike }>,
): Promise<CheckOutcome & { uid: string }> {
  await auth.authStateReady();
  const reusedSession = auth.currentUser !== null;
  const user = auth.currentUser ?? (await signIn(auth)).user;
  return { ok: true, detail: { uid: `${user.uid.slice(0, 6)}…`, reusedSession }, uid: user.uid };
}
