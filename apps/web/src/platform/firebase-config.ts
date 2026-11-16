// The public Firebase web config, and the only copy of these values in the repo. None of them is a
// secret, so they are committed (D-11): the browser key is restricted by HTTP referrer, and App
// Check (reCAPTCHA Enterprise) guards AI Logic. This file imports nothing, so Node scripts and
// Vite plugins can import it directly.
export const firebaseConfig = {
  apiKey: 'AIzaSyCtM_gse5doxGiNWNwULNwac-2jkMdpG80',
  // The hosted origin, not firebaseapp.com, so sign-in runs on the one origin the panel frames
  // (D-10, C-13).
  authDomain: 'ratchet-hybrid-ai.web.app',
  projectId: 'ratchet-hybrid-ai',
  storageBucket: 'ratchet-hybrid-ai.firebasestorage.app',
  messagingSenderId: '591120156735',
  appId: '1:591120156735:web:5cdfe23768c37fa018908a',
} as const;

export const RECAPTCHA_SITE_KEY = '6LcEziAuAAAAAOdx3xojV0U0GiKdOg1FCeDhaxKy';
export const API_KEY = firebaseConfig.apiKey;
export const APP_ID = firebaseConfig.appId;
export const PROJECT_ID = firebaseConfig.projectId;
// A Firebase web app's messaging sender ID is its project's number.
export const PROJECT_NUMBER = firebaseConfig.messagingSenderId;
