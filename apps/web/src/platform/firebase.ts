import { type FirebaseApp, initializeApp } from 'firebase/app';
import { type AppCheck, initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import {
  type Auth,
  browserPopupRedirectResolver,
  indexedDBLocalPersistence,
  initializeAuth,
} from 'firebase/auth';
import { firebaseConfig, RECAPTCHA_SITE_KEY } from './firebase-config.ts';

export type FirebaseServices = { app: FirebaseApp; appCheck: AppCheck; auth: Auth };

let services: FirebaseServices | undefined;

// Initializes Firebase once, on first use: the app, then App Check, then Auth (C-12 to C-14).
// Only the diagnostics run path calls it, so / and probe mode never spend a reCAPTCHA assessment
// (10K a month). Nothing here sets the App Check debug token; under vite dev, /local-secrets.js
// provides it before this module runs (D-11, D-23).
export function getFirebase(): FirebaseServices {
  if (services === undefined) {
    const app = initializeApp(firebaseConfig);
    // 12 h tokens with auto-refresh, never limited-use tokens.
    const appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
    const auth = initializeAuth(app, {
      persistence: indexedDBLocalPersistence,
      popupRedirectResolver: browserPopupRedirectResolver,
    });
    services = { app, appCheck, auth };
  }
  return services;
}
