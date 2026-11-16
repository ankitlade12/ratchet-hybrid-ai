import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { retry } from '../../scripts/lib/cloud.ts';

// scripts/lib/cloud.ts is the one place the cloud scripts reach gcloud and Google APIs, and it
// decides what they may print. A child Node process imports it with a fake gcloud first on PATH,
// so these cases check what a terminal would actually show (T-01-18, T-01-19, T-01-20).

const CLOUD = new URL('../../scripts/lib/cloud.ts', import.meta.url).href;
const FAKE_GCLOUD = `#!/bin/sh
case "$1" in
  auth) echo fake-access-token ;;
  fail)
    echo "ERROR: (gcloud.services.api-keys.update) PERMISSION_DENIED: API Keys API has not been used in project 591120156735 before or it is disabled. stderr-marker reason: SERVICE_DISABLED" >&2
    exit 1 ;;
  *) printf '%s\\n' "$@"; echo "prompt-to-enable=$CLOUDSDK_CORE_SHOULD_PROMPT_TO_ENABLE_API" ;;
esac
`;
const DRIVER = `
import { failureText, gcloud, googleJson } from ${JSON.stringify(CLOUD)};
const [what, url] = process.argv.slice(1);
try {
  if (what === 'lookup') console.log(gcloud(['services', 'api-keys', 'lookup', 'k']));
  else if (what === 'fail') gcloud(['fail']);
  else console.log(JSON.stringify(await googleJson(url, { method: 'PATCH', body: { a: 1 } })));
} catch (error) {
  console.log('caught: ' + failureText(error));
}
`;

let fakeBin = '';
beforeAll(() => {
  fakeBin = mkdtempSync(join(tmpdir(), 'ratchet-gcloud-'));
  writeFileSync(join(fakeBin, 'gcloud'), FAKE_GCLOUD);
  chmodSync(join(fakeBin, 'gcloud'), 0o755);
});
afterAll(() => {
  rmSync(fakeBin, { recursive: true, force: true });
});

type Run = { stdout: string; stderr: string };

// The child gets a bare environment: the fake gcloud and the system tools, nothing else.
function drive(what: string, url = ''): Promise<Run> {
  const child = spawn(process.execPath, ['--input-type=module', '-e', DRIVER, what, url], {
    env: { PATH: `${fakeBin}:/usr/bin:/bin` },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  return new Promise((resolve) => child.on('close', () => resolve({ stdout, stderr })));
}

describe('gcloud', () => {
  it('runs pinned to the project, quiet, with prompts to enable an API turned off', async () => {
    const { stdout } = await drive('lookup');
    expect(stdout.trim().split('\n')).toEqual([
      'services',
      'api-keys',
      'lookup',
      'k',
      '--project',
      'ratchet-hybrid-ai',
      '--quiet',
      'prompt-to-enable=false',
    ]);
  });

  it('reports a failed call by its status and reason, and never prints its stderr', async () => {
    const { stdout, stderr } = await drive('fail');
    expect(stdout).toContain('caught: gcloud failed with status 1 (SERVICE_DISABLED)');
    expect(`${stdout}${stderr}`).not.toContain('stderr-marker');
  });
});

describe('googleJson', () => {
  type Seen = { method: string | undefined; headers: IncomingHttpHeaders; body: string };
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      seen.push({ method: request.method, headers: request.headers, body });
      const denied = request.url === '/denied';
      const error = { code: 403, status: 'PERMISSION_DENIED', message: 'body-marker' };
      response.writeHead(denied ? 403 : 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(denied ? { error } : { done: true }));
    });
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no TCP address');
    base = `http://127.0.0.1:${address.port}`;
  });
  afterAll(() => {
    server.close();
  });

  it('sends the access token and the quota project, and returns the status and JSON', async () => {
    const { stdout } = await drive('json', `${base}/ok`);
    expect(JSON.parse(stdout)).toEqual({ status: 200, json: { done: true } });
    expect(seen.at(-1)).toMatchObject({
      method: 'PATCH',
      body: '{"a":1}',
      headers: {
        authorization: 'Bearer fake-access-token',
        'x-goog-user-project': 'ratchet-hybrid-ai',
        'content-type': 'application/json',
      },
    });
  });

  it('reports an API error by its HTTP status and error status, never its message', async () => {
    const run = await drive('json', `${base}/denied`);
    expect(run.stdout).toContain('caught: HTTP 403 PERMISSION_DENIED');
    expect(`${run.stdout}${run.stderr}`).not.toContain('body-marker');
    expect(`${run.stdout}${run.stderr}`).not.toContain('fake-access-token');
  });
});

describe('retry', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tries again, with backoff, until the value passes', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const result = retry(
      async () => ++calls,
      (n) => n === 3,
      60_000,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toEqual({ value: 3, done: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(3);
  });

  it('gives up at the deadline and reports the last value it saw', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const result = retry(
      async () => ++calls,
      () => false,
      10_000,
    );
    await vi.advanceTimersByTimeAsync(20_000);
    const settled = await result;
    expect(settled).toEqual({ value: calls, done: false });
    expect(calls).toBeGreaterThan(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(settled.value);
  });
});

describe('runMain', () => {
  // `--apply | grep -q '^apply: no change$'` is how the plans check a second run: grep stops
  // reading at the first match, while the script still prints lines between its network calls.
  it('stops quietly, with the SIGPIPE status, when the reader of its output goes away', async () => {
    const script = `
      import { runMain } from ${JSON.stringify(CLOUD)};
      runMain('fixture', async () => {
        console.log('apply: no change');
        for (let i = 0; i < 20; i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          console.log('fixture line ' + i);
        }
        return 0;
      });
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { PATH: '/usr/bin:/bin' },
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdout.once('data', () => child.stdout.destroy());
    const status = await new Promise((resolve) => child.on('close', resolve));
    expect(stderr).toBe('');
    expect(status).toBe(141);
  });
});
