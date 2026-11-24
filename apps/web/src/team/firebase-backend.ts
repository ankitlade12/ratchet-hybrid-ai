// The team plane's Firebase backend, loaded through import() once the plane starts (D-35): Auth from
// the page's App Check-protected app (indexedDBLocalPersistence, so the side panel and a tab share
// one user, D-18) and Firestore behind the team data port, itself loaded on first use.
import { onIdTokenChanged, signInAnonymously, type User } from 'firebase/auth';
import { getFirebase } from '../platform/firebase.ts';
import { getFirestorePort } from '../platform/firestore.ts';
import type { SessionUser } from './auth-session.ts';
import type { TeamBackend } from './team-plane.ts';

function sessionUser(user: User): SessionUser {
  return { uid: user.uid, isAnonymous: user.isAnonymous, displayName: user.displayName };
}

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
    },
    port: () => getFirestorePort(),
  };
}
