// App Check after an offline boot (D-44; research Pitfall 1, A7). A page that booted offline with
// no valid cached token never loads reCAPTCHA once it reconnects: App Check's loader only listens
// for the script's load, so getToken waits forever and cloud calls would time out in silence. Back
// online, this races getToken against 5 s; when it loses, the shell asks the agent to reload, and
// a token that arrives late takes the notice back. A page that booted online arms nothing. It never
// sees a token: the result of getToken is dropped unread.

export const APP_CHECK_TIMEOUT_MS = 5_000;

export type AppCheckWatchOptions = {
  // navigator.onLine when App Check initialized.
  bootedOffline: boolean;
  // getToken(appCheck, false): the cached token when valid, else a new one.
  getToken: () => Promise<unknown>;
  onStuck: () => void;
  // The token arrived after all, later than the timeout.
  onRecovered?: () => void;
  timeoutMs?: number;
  // Where `online` fires: the window unless a test passes its own.
  target?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
};

// Returns a function that disarms the watch.
export function watchAppCheckAfterOfflineBoot(options: AppCheckWatchOptions): () => void {
  const target = options.target ?? globalThis;
  if (!options.bootedOffline) return () => {};
  const timeoutMs = options.timeoutMs ?? APP_CHECK_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stuck = false;

  function onOnline(): void {
    // The first reconnect decides; App Check either loaded then or needs the page reloaded.
    target.removeEventListener('online', onOnline);
    let settled = false;
    timer = setTimeout(() => {
      if (settled) return;
      stuck = true;
      options.onStuck();
    }, timeoutMs);
    options.getToken().then(
      () => {
        settled = true;
        clearTimeout(timer);
        if (stuck) options.onRecovered?.();
      },
      () => {
        // A refusal settled the race: App Check answered, and the cloud's own errors (E1) say why.
        settled = true;
        clearTimeout(timer);
      },
    );
  }

  target.addEventListener('online', onOnline);
  return () => {
    target.removeEventListener('online', onOnline);
    clearTimeout(timer);
  };
}

// App Check refusing this browser (D-21, with Firestore enforced): the exchange answered 403 and
// App Check then throttles for a day, or reCAPTCHA never loaded. Cloud calls report it themselves
// (E1), but Team and the Dashboard make none, so their reads would wait in silence (seen live on
// 2026-11-24: "Loading your team's counts…" for good). A page that booted online reads getToken
// once, and a refusal raises E1, and on those pages E14, as a refused cloud call would. A network
// failure is no refusal: the offline notices cover it. The token itself is dropped unread.
const REFUSALS = new Set([
  'appCheck/fetch-status-error',
  'appCheck/initial-throttle',
  'appCheck/throttled',
  'appCheck/recaptcha-error',
]);

export type AppCheckRefusalOptions = {
  bootedOffline: boolean;
  getToken: () => Promise<unknown>;
  onRefused: () => void;
};

export function watchAppCheckRefusal(options: AppCheckRefusalOptions): void {
  if (options.bootedOffline) return;
  options.getToken().then(
    () => {},
    (error: unknown) => {
      const code =
        typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : null;
      if (typeof code === 'string' && REFUSALS.has(code)) options.onRefused();
    },
  );
}
