import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

// emulator-ping runs inside firebase emulators:exec, which sets FIRESTORE_EMULATOR_HOST. Here a
// local HTTP server stands in for the emulator, so only its status code matters.

const PING = fileURLToPath(new URL('../../scripts/emulator-ping.ts', import.meta.url));

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

async function emulatorAnswering(status: number): Promise<string> {
  const fake = createServer((_request, response) => {
    response.statusCode = status;
    response.end('ok');
  });
  server = fake;
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const address = fake.address();
  if (address === null || typeof address === 'string') throw new Error('no TCP address');
  return `127.0.0.1:${address.port}`;
}

function ping(host: string | undefined): Promise<{ status: number | null; output: string }> {
  const { FIRESTORE_EMULATOR_HOST: _removed, ...env } = process.env;
  const child = spawn(process.execPath, [PING], {
    env: host === undefined ? env : { ...env, FIRESTORE_EMULATOR_HOST: host },
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  return new Promise((resolve) => child.on('close', (status) => resolve({ status, output })));
}

describe('emulator-ping', () => {
  it('fails when FIRESTORE_EMULATOR_HOST is unset, naming the variable', async () => {
    const result = await ping(undefined);
    expect(result.status).toBe(1);
    expect(result.output).toContain('FIRESTORE_EMULATOR_HOST');
  });

  it('passes when the emulator answers 200', async () => {
    const result = await ping(await emulatorAnswering(200));
    expect(result).toEqual({ status: 0, output: 'emulator-ping: status 200\n' });
  });

  it('fails when the emulator answers any other status', async () => {
    const result = await ping(await emulatorAnswering(503));
    expect(result).toEqual({ status: 1, output: 'emulator-ping: status 503\n' });
  });
});
