import type { Plugin } from 'vite';
import { devTokenFor } from '../../../scripts/lib/appcheck-tokens.ts';

export type SecretsResponse = {
  setHeader(name: string, value: string): unknown;
  end(body: string): unknown;
};
export type DevServer = {
  middlewares: {
    use(path: string, handle: (request: unknown, response: SecretsResponse) => void): unknown;
  };
};
export type DevTokenOptions = { appId: string; readToken?: (appId: string) => string };

// RED stub: the unsafe shape this plugin corrects. It applies to builds too, injects no script,
// reads the token once at startup, and assigns even an empty token.
export function localSecretsBody(token: string): string {
  return `self.FIREBASE_APPCHECK_DEBUG_TOKEN = ${JSON.stringify(token)};\n`;
}

export function devAppCheckDebugToken({ appId, readToken = devTokenFor }: DevTokenOptions) {
  const token = readToken(appId);
  return {
    name: 'ratchet:dev-appcheck-debug-token',
    // Vite's default: the plugin runs in dev and in builds alike.
    apply: undefined,
    configureServer(server: DevServer) {
      server.middlewares.use('/local-secrets.js', (_request, response) => {
        response.end(localSecretsBody(token));
      });
    },
    transformIndexHtml: () => [],
  } satisfies Plugin;
}
