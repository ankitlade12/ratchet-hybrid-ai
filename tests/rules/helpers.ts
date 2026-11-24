// The rules suite's emulator helper (D-41): the installed modular Firebase SDK's lite build, one named
// app per client with connectFirestoreEmulator's mockUserToken (real provider claims, so anonymous
// and Google users differ as they do in production), plus three emulator REST endpoints: load the
// committed rules, clear every document, and the `owner` token that bypasses rules for seeding and
// reading back. Nothing is installed; the probe behind RESEARCH's outcome table used the same calls.
// It runs only under `npm run test:rules` (firebase emulators:exec), which sets
// FIRESTORE_EMULATOR_HOST.
import { readFileSync } from 'node:fs';
import { deleteApp, type FirebaseApp, initializeApp } from 'firebase/app';
import * as lite from 'firebase/firestore/lite';
import { expect } from 'vitest';
import type { TeamDataPort } from '../../apps/web/src/platform/data-port.ts';
import { createFirestorePort } from '../../apps/web/src/platform/firestore.ts';

export const PROJECT = 'demo-ratchet';

const HOST_PORT = process.env.FIRESTORE_EMULATOR_HOST;
if (HOST_PORT === undefined || HOST_PORT === '') {
  throw new Error(
    'FIRESTORE_EMULATOR_HOST is not set: run the rules suite with npm run test:rules (firebase emulators:exec)',
  );
}
const [HOST = '127.0.0.1', PORT_TEXT = '8080'] = HOST_PORT.split(':');
const PORT = Number(PORT_TEXT);
const BASE = `http://${HOST}:${PORT}`;
const DOCUMENTS = `projects/${PROJECT}/databases/(default)/documents`;

const RULES_FILE = new URL('../../firestore.rules', import.meta.url);

// The SDK logs every refused request with its whole body; the suite expects most of them, and the
// assertions carry the outcome.
lite.setLogLevel('silent');

// The committed rules, as the deploy would send them.
export function committedRules(): string {
  return readFileSync(RULES_FILE, 'utf8');
}

// Loads rules into the emulator; the committed file unless a test passes its own text.
export async function loadRules(text = committedRules()): Promise<void> {
  const response = await fetch(`${BASE}/emulator/v1/projects/${PROJECT}:securityRules`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: text }] } }),
  });
  if (!response.ok) {
    // The emulator's compile error names the rule and line; it holds no secret.
    throw new Error(
      `rules load failed (${response.status}): ${(await response.text()).slice(0, 2000)}`,
    );
  }
}

// Deletes every document in the emulator's database.
export async function clearData(): Promise<void> {
  const response = await fetch(`${BASE}/emulator/v1/${DOCUMENTS}`, { method: 'DELETE' });
  if (!response.ok) throw new Error(`clearing the emulator failed (${response.status})`);
}

export type Provider = 'anonymous' | 'google.com';
export type Client = { db: lite.Firestore; uid: string | null; app: FirebaseApp };

const apps: FirebaseApp[] = [];
let appCount = 0;

function named(): FirebaseApp {
  appCount += 1;
  const app = initializeApp({ projectId: PROJECT, apiKey: 'rules-suite' }, `rules-${appCount}`);
  apps.push(app);
  return app;
}

// A signed-in client with the given uid and sign-in provider, or an unauthenticated one.
export function client(user: { uid: string; provider?: Provider } | null): Client {
  const app = named();
  const db = lite.getFirestore(app);
  if (user === null) {
    lite.connectFirestoreEmulator(db, HOST, PORT);
  } else {
    lite.connectFirestoreEmulator(db, HOST, PORT, {
      mockUserToken: {
        sub: user.uid,
        user_id: user.uid,
        firebase: { sign_in_provider: user.provider ?? 'google.com', identities: {} },
      },
    });
  }
  return { db, uid: user?.uid ?? null, app };
}

// The emulator's owner: every request bypasses the rules, for seeding and reading back.
export function admin(): Client {
  const app = named();
  const db = lite.getFirestore(app);
  lite.connectFirestoreEmulator(db, HOST, PORT, { mockUserToken: 'owner' });
  return { db, uid: null, app };
}

// The app's own team data port over a client, so the suite runs the modules the app runs.
export function portFor(c: Client): TeamDataPort {
  return createFirestorePort(lite, c.db);
}

// Closes every app the helper made; call it in afterAll.
export async function closeClients(): Promise<void> {
  await Promise.all(apps.splice(0).map((app) => deleteApp(app)));
}

// The write or read was refused by the rules: it rejects with permission-denied.
export async function denied(attempt: Promise<unknown>): Promise<void> {
  await expect(attempt).rejects.toMatchObject({ code: 'permission-denied' });
}

// The write or read went through.
export async function allowed<T>(attempt: Promise<T>): Promise<T> {
  return await attempt;
}

// Firebase Auth uids are 28 characters; a real team's ID is a 20-character auto ID.
export function uidFor(label: string): string {
  return label.padEnd(28, '0').slice(0, 28);
}
