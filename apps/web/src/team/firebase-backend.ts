// The team plane's Firebase backend, loaded through import() once the plane starts (D-35): Auth from
// the page's App Check-protected app (indexedDBLocalPersistence, so the side panel and a tab share
// one user, D-18) and Firestore behind the team data port, itself loaded on first use. Google
// sign-in links the anonymous user in place with linkWithPopup, in a normal tab only (D-02, D-19);
// never Chrome's own identity API or Firebase's web-extension Auth build (a repo fence holds it).
import {
  type AuthError,
  GoogleAuthProvider,
  getAdditionalUserInfo,
  linkWithPopup,
  onIdTokenChanged,
  signInAnonymously,
  signInWithCredential,
  signOut,
  type User,
  type UserCredential,
} from 'firebase/auth';
import { PortError, portCode } from '../platform/data-port.ts';
import { getFirebase } from '../platform/firebase.ts';
import { getFirestorePort } from '../platform/firestore.ts';
import {
  accountName,
  firstNameFrom,
  type GoogleUser,
  type LinkOutcome,
  type SessionUser,
} from './auth-session.ts';
import type { TeamBackend } from './team-plane.ts';

function sessionUser(user: User): SessionUser {
  return { uid: user.uid, isAnonymous: user.isAnonymous, displayName: accountName(user) };
}

// The user and the first name the Google profile offers (getAdditionalUserInfo's given_name).
function googleUser(credential: UserCredential): GoogleUser {
  const profile = getAdditionalUserInfo(credential)?.profile;
  return {
    user: sessionUser(credential.user),
    firstName: firstNameFrom(profile?.given_name, credential.user.displayName),
  };
}

// Auth's errors reach the plane as their code only, never their message or customData.
const coded = (error: unknown) => new PortError(portCode(error));

export function createFirebaseBackend(): TeamBackend {
  const { auth } = getFirebase();
  return {
    auth: {
      authStateReady: () => auth.authStateReady(),
      currentUser: () => (auth.currentUser === null ? null : sessionUser(auth.currentUser)),
      // ID-token events, never auth-state ones: the same-uid Google upgrade fires only these
      // (research Pitfall 3).
      onIdTokenChanged: (listener) =>
        onIdTokenChanged(auth, (user) => listener(user === null ? null : sessionUser(user))),
      signInAnonymously: async () => sessionUser((await signInAnonymously(auth)).user),
      // Called first in the click (D-02): linkWithPopup opens the popup in this same task.
      linkWithPopup(): Promise<LinkOutcome> {
        const user = auth.currentUser;
        if (user === null) return Promise.reject(new PortError('auth/no-current-user'));
        return linkWithPopup(user, new GoogleAuthProvider()).then(
          (credential): LinkOutcome => ({ kind: 'linked', ...googleUser(credential) }),
          (error: unknown): LinkOutcome => {
            if (portCode(error) !== 'auth/credential-already-in-use') throw coded(error);
            // D-03: the account already has a Ratchet user; its credential signs in to it.
            const credential = GoogleAuthProvider.credentialFromError(error as AuthError);
            if (credential === null) throw coded(error);
            return {
              kind: 'in-use',
              signIn: () =>
                signInWithCredential(auth, credential).then(googleUser, (failure) => {
                  throw coded(failure);
                }),
            };
          },
        );
      },
      signOut: () =>
        signOut(auth).catch((error: unknown) => {
          throw coded(error);
        }),
    },
    port: () => getFirestorePort(),
  };
}
