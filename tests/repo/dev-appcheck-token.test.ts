import { describe, expect, it } from 'vitest';
import {
  type DevServer,
  devAppCheckDebugToken,
  localSecretsBody,
  type SecretsResponse,
} from '../../apps/web/vite/dev-appcheck-token.ts';
import { GATE_RULES } from '../../scripts/gate-debug-token.ts';

// The dev plugin is driven with plain objects: a fake token reader, a dev server that records the
// middleware it is given, and responses that record their headers and body. The real configstore
// is never read.

const APP_ID = '1:2:web:3';

type Handle = Parameters<DevServer['middlewares']['use']>[1];

function routesOf(plugin: ReturnType<typeof devAppCheckDebugToken>): Map<string, Handle> {
  const routes = new Map<string, Handle>();
  plugin.configureServer({ middlewares: { use: (path, handle) => routes.set(path, handle) } });
  return routes;
}

function request(handle: Handle | undefined) {
  const response = {
    headers: new Map<string, string>(),
    body: '',
    setHeader(name: string, value: string) {
      this.headers.set(name.toLowerCase(), value);
    },
    end(body: string) {
      this.body = body;
    },
  } satisfies SecretsResponse & { headers: Map<string, string>; body: string };
  handle?.({}, response);
  return response;
}

const rulesFiring = (text: string) =>
  GATE_RULES.filter((rule) => rule.pattern.test(text)).map((rule) => rule.name);

describe('the dev App Check debug token', () => {
  it('applies only to the dev server, never to a build', () => {
    const plugin = devAppCheckDebugToken({ appId: APP_ID, readToken: () => '' });
    expect(plugin.name).toBe('ratchet:dev-appcheck-debug-token');
    expect(plugin.apply).toBe('serve');
  });

  it('prepends one classic script for /local-secrets.js to the page head', () => {
    const plugin = devAppCheckDebugToken({ appId: APP_ID, readToken: () => '' });
    expect(plugin.transformIndexHtml()).toEqual([
      { tag: 'script', attrs: { src: '/local-secrets.js' }, injectTo: 'head-prepend' },
    ]);
  });

  it('assigns the token as a JSON string, which the gate would catch in a build', () => {
    expect(localSecretsBody('tok')).toBe('self.FIREBASE_APPCHECK_DEBUG_TOKEN = "tok";\n');
    expect(localSecretsBody('a"b')).toBe('self.FIREBASE_APPCHECK_DEBUG_TOKEN = "a\\"b";\n');
    expect(rulesFiring(localSecretsBody('tok'))).toEqual(['literal-assignment']);
  });

  it('assigns nothing without a token, in a comment the gate passes', () => {
    const body = localSecretsBody('');
    expect(body).toBe('/* no local App Check debug token */\n');
    expect(rulesFiring(body)).toEqual([]);
  });

  it('reads the token on every request and lets no response be cached', () => {
    const reads: string[] = [];
    const tokens = ['first-token', 'second-token'];
    const plugin = devAppCheckDebugToken({
      appId: APP_ID,
      readToken: (appId) => {
        reads.push(appId);
        return tokens[reads.length - 1] ?? '';
      },
    });
    const routes = routesOf(plugin);
    expect([...routes.keys()]).toEqual(['/local-secrets.js']);

    const responses = [
      request(routes.get('/local-secrets.js')),
      request(routes.get('/local-secrets.js')),
    ];
    expect(reads).toEqual([APP_ID, APP_ID]);
    expect(responses.map((response) => response.body)).toEqual([
      localSecretsBody('first-token'),
      localSecretsBody('second-token'),
    ]);
    for (const response of responses) {
      expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });
});
