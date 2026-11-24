import { type FirebaseApp, initializeApp } from 'firebase/app';
import { type AppCheck, initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import {
  type Auth,
  browserPopupRedirectResolver,
  indexedDBLocalPersistence,
  initializeAuth,
} from 'firebase/auth';
import { firebaseConfig, RECAPTCHA_SITE_KEY } from './firebase-config.ts';
import { applyJudgeToken } from './judge-token.ts';

export type CoreServices = { app: FirebaseApp; appCheck: AppCheck };
export type FirebaseServices = CoreServices & { auth: Auth };

let core: CoreServices | undefined;
let services: FirebaseServices | undefined;

// The app, then App Check, once per page (C-12, D-28). App Check comes first because AI captures it
// when getAI runs (research P7), so the Workspace calls this before getAI and Remote Config. Only
// the Workspace and the diagnostics run path call it, so / never spends a reCAPTCHA assessment (10K
// a month). Under vite dev, /local-secrets.js provides the App Check debug token before this module
// runs (D-11, D-23). A judge's token, kept in this browser, reaches App Check here, before it
// initializes, whichever route initializes it first (D-28; code review IN-04): the SDK reads the
// global once.
export function getCore(): CoreServices {
  if (core === undefined) {
    applyJudgeToken();
    const app = initializeApp(firebaseConfig);
    // 12 h tokens with auto-refresh, never limited-use tokens.
    const appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
    core = { app, appCheck };
  }
  return core;
}

// The core services plus Auth, for /diagnostics (C-12 to C-14) and the team plane (Phase 4): its
// Firebase backend (team/firebase-backend.ts) signs in anonymously and links Google on this Auth
// instance, after the page's first paint and only through import(), so the entry chunk never holds
// Auth (D-01, D-02, D-35).
export function getFirebase(): FirebaseServices {
  if (services === undefined) {
    const { app, appCheck } = getCore();
    const auth = initializeAuth(app, {
      persistence: indexedDBLocalPersistence,
      popupRedirectResolver: browserPopupRedirectResolver,
    });
    services = { app, appCheck, auth };
  }
  return services;
}
