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
import {
  type DocData,
  type PortValue,
  portCode,
  SERVER_TIME,
  type TeamDataPort,
  type WriteOp,
} from '../../apps/web/src/platform/data-port.ts';
import { createFirestorePort } from '../../apps/web/src/platform/firestore.ts';

export const PROJECT = 'demo-ratchet';

const HOST_PORT = process.env.FIRESTORE_EMULATOR_HOST;
if (HOST_PORT === undefined || HOST_PORT === '') {
  throw new Error(
    'FIRESTORE_EMULATOR_HOST is not set: run the rules suite with npm run test:rules (firebase emulators:exec)',
  );
}
const [HOST = '127.0.0.1', PORT_TEXT = '8187'] = HOST_PORT.split(':');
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

// The write or read went through: a refusal fails the test as an assertion, naming its code.
export async function allowed<T>(attempt: Promise<T>): Promise<T> {
  try {
    return await attempt;
  } catch (error) {
    return expect.fail(`expected the request to be allowed, but it failed (${portCode(error)})`);
  }
}

// Firebase Auth uids are 28 characters; a real team's ID is a 20-character auto ID.
export function uidFor(label: string): string {
  return label.padEnd(28, '0').slice(0, 28);
}

// The cast the path suites share: a Google lead and agent of one real team, a Google outsider, an
// anonymous visitor, and the team, its invite code and this device's client ID.
export const LEAD = uidFor('leadUid');
export const AGENT = uidFor('agentUid');
export const OUTSIDER = uidFor('outsiderUid');
export const ANON = uidFor('anonUid');
export const TEAM = 'TeamAutoId0000000001';
export const TEAM_NAME = 'Northwind support';
export const CODE = '7K3M9QXR2B5T8VWZ';
export const CLIENT_ID = 'client_0123456789abcdef';
export const DAY_MS = 86_400_000;

// A document written as the emulator's owner, past the rules: Dates become timestamps, which the
// rules compare with request.time (invite expiry, D-09).
export async function seed(path: string, data: Record<string, unknown>): Promise<void> {
  const owner = admin();
  const fields = Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      value instanceof Date ? lite.Timestamp.fromDate(value) : value,
    ]),
  );
  await lite.setDoc(lite.doc(owner.db, path), fields);
}

// The real team: its document, its Google lead and, unless left out, its agent who joined with
// CODE (the member document, and the joins document that holds the code, A-WR-01); and the invite
// itself, created `inviteAgeMs` ago.
export async function seedTeam(
  options: { agent?: boolean; inviteAgeMs?: number | null } = {},
): Promise<void> {
  const now = Date.now();
  await seed(`teams/${TEAM}`, {
    name: TEAM_NAME,
    createdBy: LEAD,
    createdAt: new Date(now - DAY_MS),
    sandbox: false,
  });
  await seed(`teams/${TEAM}/members/${LEAD}`, {
    role: 'lead',
    joinedAt: new Date(now - DAY_MS),
    name: 'Dana',
  });
  if (options.agent !== false) {
    await seed(`teams/${TEAM}/members/${AGENT}`, {
      role: 'agent',
      joinedAt: new Date(now - DAY_MS / 2),
      name: 'Maya',
    });
    await seed(`teams/${TEAM}/joins/${AGENT}`, { inviteCode: CODE });
  }
  if (options.inviteAgeMs !== null) {
    await seed(`invites/${CODE}`, {
      teamId: TEAM,
      teamName: TEAM_NAME,
      createdBy: LEAD,
      createdAt: new Date(now - (options.inviteAgeMs ?? DAY_MS)),
    });
  }
}

// The join batch (D-10, A-WR-01), as joinTeam sends it: the member document with no code, the joins
// document holding the code, and the pointer. `member` and `join` override or add fields; `teamId`
// joins another team.
export function joinBatch(
  uid: string,
  options: {
    member?: Record<string, PortValue>;
    join?: Record<string, PortValue>;
    teamId?: string;
  } = {},
): WriteOp[] {
  const teamId = options.teamId ?? TEAM;
  return [
    {
      op: 'set',
      path: `teams/${teamId}/members/${uid}`,
      data: { role: 'agent', joinedAt: SERVER_TIME, name: 'Sam', ...options.member },
    },
    {
      op: 'set',
      path: `teams/${teamId}/joins/${uid}`,
      data: { inviteCode: CODE, ...options.join },
    },
    { op: 'set', path: `users/${uid}`, data: { teamId, updatedAt: SERVER_TIME } },
  ];
}

// A user's sandbox, as the sandbox batch makes it.
export async function seedSandbox(uid: string): Promise<void> {
  await seed(`teams/${uid}`, {
    name: 'Sandbox',
    createdBy: uid,
    createdAt: new Date(),
    sandbox: true,
  });
  await seed(`teams/${uid}/members/${uid}`, { role: 'lead', joinedAt: new Date(), name: 'You' });
}

// A document as the owner reads it back (timestamps as epoch ms), or null.
export function read(path: string): Promise<DocData | null> {
  return portFor(admin()).get(path);
}

// The ticket-like text no path may hold (PRIV-02): a customer's words, an order number, an amount.
export const TICKET_TEXT =
  'Hi, my Alder Camp Stove (order NWO-30417, $89.00) was charged twice. Please refund one charge.';

// How many documents of a collection ID exist anywhere in the database, as the owner counts them
// (a collection-group query: every team's hours, for example).
export async function groupCount(collectionId: string): Promise<number> {
  const snapshot = await lite.getDocs(lite.collectionGroup(admin().db, collectionId));
  return snapshot.size;
}
