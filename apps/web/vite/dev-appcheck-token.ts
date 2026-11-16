import type { Plugin } from 'vite';
import { devTokenFor } from '../../../scripts/lib/appcheck-tokens.ts';

// Dev-server-only App Check debug token (D-11). vite dev serves /local-secrets.js, a classic head
// script whose body is read from configstore on every request, and a classic head script runs
// before the deferred module entry, so the global exists before initializeAppCheck. A build never
// runs this plugin (apply: 'serve'). The token never goes through define, a VITE_ variable or an
// .env file: a production build inlines the first two and loads .env.local too. vite preview serves
// the production build, so App Check fails there by design.

const LOCAL_SECRETS = '/local-secrets.js';

// The parts of Vite's dev server this plugin touches, so tests can drive it with plain objects.
export type SecretsRequest = {
  headers: { readonly [name: string]: string | string[] | undefined };
};
export type SecretsResponse = {
  setHeader(name: string, value: string): unknown;
  end(body: string): unknown;
};
export type DevServer = {
  middlewares: {
    use(
      path: string,
      handle: (request: SecretsRequest, response: SecretsResponse) => void,
    ): unknown;
  };
};
export type DevTokenOptions = { appId: string; readToken?: (appId: string) => string };

// JSON.stringify escapes the value. Without a token nothing is assigned (C-23: a machine or CI
// without a debug token is normal), and App Check then fails on localhost with the SDK's own error.
export function localSecretsBody(token: string): string {
  return token
    ? `self.FIREBASE_APPCHECK_DEBUG_TOKEN = ${JSON.stringify(token)};\n`
    : '/* no local App Check debug token */\n';
}

export function devAppCheckDebugToken({ appId, readToken = devTokenFor }: DevTokenOptions) {
  return {
    name: 'ratchet:dev-appcheck-debug-token',
    apply: 'serve',
    configureServer(server: DevServer) {
      server.middlewares.use(LOCAL_SECRETS, (request, response) => {
        // CORS does not stop a <script src> from another site, so any page the developer visits
        // could include this URL and read the global. Browsers mark the dev page's own request
        // same-origin; any other gets the no-token body, and the token is not even read.
        const fromTheDevPage = request.headers['sec-fetch-site'] === 'same-origin';
        response.setHeader('content-type', 'text/javascript; charset=utf-8');
        response.setHeader('cache-control', 'no-store');
        response.end(localSecretsBody(fromTheDevPage ? readToken(appId) : ''));
      });
    },
    transformIndexHtml: () => [
      { tag: 'script', attrs: { src: LOCAL_SECRETS }, injectTo: 'head-prepend' },
    ],
  } satisfies Plugin;
}
