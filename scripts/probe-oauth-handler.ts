// Checks, without signing in, that Google accepts the web.app auth handler as an OAuth redirect URI
// (D-10, Pitfall 3). For each host it asks Identity Toolkit for a Google sign-in URL that returns to
// https://<host>/__/auth/handler, then reads where that URL redirects: Google's sign-in page means
// the handler is registered, and a redirect_uri_mismatch error page means it is missing.
// firebaseapp.com, which Firebase registers itself, is the control.
//
//   node scripts/probe-oauth-handler.ts [--wait <minutes>]
//
// Prints "<host>: registered", "missing" or "unknown" only, never the sign-in URL or its session
// ID. Exits 0 only when web.app is registered. --wait re-probes with backoff until it is or the
// time runs out (plan 01-07 runs it before the guided session).
import { API_KEY, PROJECT_ID } from '../apps/web/src/platform/firebase-config.ts';
import { HOSTED_ORIGIN } from '../packages/bridge/src/origins.ts';
import { field, retry, runMain } from './lib/cloud.ts';

export type OAuthHandlerState = 'registered' | 'missing' | 'unknown';
type HostState = { host: string; state: OAuthHandlerState };

const WEB_APP_HOST = new URL(HOSTED_ORIGIN).host;
const HOSTS = [`${PROJECT_ID}.firebaseapp.com`, WEB_APP_HOST];
const CREATE_AUTH_URI = `https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${API_KEY}`;
const GOOGLE_ACCOUNTS = 'accounts.google.com';

// authError is a base64 protocol buffer that names the error. A '+' left unescaped in the query
// reads back as a space.
function authErrorText(url: URL): string {
  const value = url.searchParams.get('authError');
  return value === null ? '' : Buffer.from(value.replaceAll(' ', '+'), 'base64').toString('latin1');
}

export function classifyOAuthLocation(location: string | null): OAuthHandlerState {
  const url = location === null ? null : URL.parse(location);
  if (url === null || url.protocol !== 'https:' || url.host !== GOOGLE_ACCOUNTS) return 'unknown';
  if (/^(\/v\d+)?\/signin(\/v\d+)?\/identifier$/.test(url.pathname)) return 'registered';
  if (
    url.pathname === '/signin/oauth/error' &&
    authErrorText(url).includes('redirect_uri_mismatch')
  ) {
    return 'missing';
  }
  return 'unknown';
}

async function probeHost(host: string): Promise<OAuthHandlerState> {
  try {
    const created = await fetch(CREATE_AUTH_URI, {
      method: 'POST',
      // An allowed referrer, once the key is restricted.
      headers: { 'content-type': 'application/json', referer: `https://${host}/` },
      body: JSON.stringify({
        providerId: 'google.com',
        continueUri: `https://${host}/__/auth/handler`,
      }),
    });
    const authUri = field(await created.json().catch(() => null), 'authUri');
    if (!created.ok || typeof authUri !== 'string') return 'unknown';
    if (URL.parse(authUri)?.host !== GOOGLE_ACCOUNTS) return 'unknown';
    const signIn = await fetch(authUri, { redirect: 'manual' });
    await signIn.body?.cancel();
    const location = signIn.headers.get('location');
    return classifyOAuthLocation(location && (URL.parse(location, authUri)?.href ?? null));
  } catch {
    return 'unknown';
  }
}

async function probeHosts(): Promise<HostState[]> {
  return Promise.all(HOSTS.map(async (host) => ({ host, state: await probeHost(host) })));
}

const webAppRegistered = (states: readonly HostState[]) =>
  states.some(({ host, state }) => host === WEB_APP_HOST && state === 'registered');

function parseWaitMinutes(argv: readonly string[]): number | null {
  if (argv.length === 0) return 0;
  const [flag, minutes] = argv;
  if (argv.length === 2 && flag === '--wait' && /^\d+(\.\d+)?$/.test(minutes ?? '')) {
    return Number(minutes);
  }
  return null;
}

async function main(argv: string[]): Promise<number> {
  const minutes = parseWaitMinutes(argv);
  if (minutes === null) {
    console.error('usage: node scripts/probe-oauth-handler.ts [--wait <minutes>]');
    return 1;
  }
  const { value: states } = await retry(
    probeHosts,
    webAppRegistered,
    minutes * 60_000,
    (_last, wait) => {
      console.error(
        `retry: ${WEB_APP_HOST} not registered yet; next in ${Math.ceil(wait / 1000)} s`,
      );
    },
  );
  for (const { host, state } of states) console.log(`${host}: ${state}`);
  return webAppRegistered(states) ? 0 : 1;
}

if (import.meta.main) runMain('probe-oauth-handler', main);
