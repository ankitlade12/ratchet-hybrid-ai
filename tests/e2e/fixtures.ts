import { test as base, expect, type Page } from '@playwright/test';
import type { RatchetScript } from '../../apps/web/src/app/scripted-model.ts';
import type { TeamScript } from '../../apps/web/src/app/scripted-team.ts';
import { APP_ID } from '../../apps/web/src/platform/firebase-config.ts';
import { devTokenFor } from '../../scripts/lib/appcheck-tokens.ts';

// What the fake on-device model reports and streams. The default is a browser without Nano.
// A create() on a downloadable or downloading model plays a scripted download instead of a real one:
// availability() reads 'downloading' while it runs, the monitor gets `downloadProgress` (by
// default 0, 0.5 and 1) `downloadStepMs` apart, and one more step later create() settles. With
// `becomeAvailableAfterCreate` the model is available from then on; with `failCreate` create()
// rejects; otherwise availability() reads as configured again.
export type NanoConfig = {
  availability: string;
  chunks: string[];
  delayMs: number;
  becomeAvailableAfterCreate?: boolean;
  failCreate?: boolean;
  downloadProgress?: number[];
  downloadStepMs?: number;
};

// How many times the page called the fake's create(), from its own count.
export function fakeNanoCreates(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (globalThis as { __ratchetFakeNano?: { creates: number } }).__ratchetFakeNano?.creates ?? 0,
  );
}

// A fake Prompt API. Playwright serializes this function into each page, so it must stay
// self-contained. It drives the SDK's real on-device branch, which reads the global LanguageModel
// and calls availability, create, promptStreaming, prompt and destroy. The installed Chrome ships a
// real LanguageModel, and a throwaway profile may report the model downloadable, where one create()
// would start a 4 GB download; the fake replaces it before any page script runs (T-03-03).
export function fakeNano(cfg: NanoConfig) {
  const fake = { creates: 0, availability: cfg.availability };
  Object.assign(globalThis, { __ratchetFakeNano: fake });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const session = () => ({
    promptStreaming: () =>
      new ReadableStream<string>({
        async start(c) {
          for (const chunk of cfg.chunks) {
            await new Promise((r) => setTimeout(r, cfg.delayMs));
            c.enqueue(chunk);
          }
          c.close();
        },
      }),
    prompt: async () => cfg.chunks.join(''),
    destroy() {},
  });
  Object.defineProperty(window, 'LanguageModel', {
    configurable: true,
    writable: true,
    value: {
      availability: async () => fake.availability,
      create: async (o?: { monitor?: (m: EventTarget) => void }) => {
        fake.creates += 1;
        const m = new EventTarget();
        o?.monitor?.(m);
        const progress = (loaded: number) =>
          m.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
        if (fake.availability !== 'downloadable' && fake.availability !== 'downloading') {
          for (const loaded of [0, 0.5, 1]) progress(loaded);
          return session();
        }
        fake.availability = 'downloading';
        const step = cfg.downloadStepMs ?? 0;
        for (const loaded of cfg.downloadProgress ?? [0, 0.5, 1]) {
          await wait(step);
          progress(loaded);
        }
        // Chrome unpacks the model after the last byte, before create() settles.
        await wait(step);
        if (cfg.failCreate) {
          fake.availability = cfg.availability;
          throw new DOMException('The download stopped.', 'NetworkError');
        }
        fake.availability = cfg.becomeAvailableAfterCreate ? 'available' : cfg.availability;
        return session();
      },
    },
  });
}

// Specs override the fake with test.use({ nano: { ... } }).
export const test = base.extend<{ nano: NanoConfig }>({
  nano: [{ availability: 'unavailable', chunks: [], delayMs: 0 }, { option: true }],
  // Installed on the context, so the fake is in place before any script of every page the test
  // opens, popups included, on every navigation.
  context: async ({ context, nano }, use) => {
    await context.addInitScript(fakeNano, nano);
    await use(context);
  },
});

export { expect };

// The draft a script with no draft call gets (plan 03-12): every answered ticket drafts its reply,
// so the specs written before drafts get one plain draft per tier instead of a ScriptMiss. A script
// that scripts any draft call gets no default, and a draft it doesn't fit still misses.
export const DEFAULT_DRAFT =
  'Hi [customer name],\n\nThanks for writing in. We’re looking into this now.\n\nBest regards,\n[your name]';

// Hands a test build its script before any page script runs (D-30): the Workspace then answers
// from the labeled scripted adapter, with no Firebase, instead of Gemini.
export async function script(page: Page, value: RatchetScript): Promise<void> {
  const scripted: RatchetScript = value.calls.some((call) => call.task === 'draft')
    ? value
    : {
        ...value,
        calls: [
          ...value.calls,
          { task: 'draft', tier: 'device', text: DEFAULT_DRAFT },
          { task: 'draft', tier: 'cloud', text: DEFAULT_DRAFT },
        ],
      };
  await page.addInitScript((given) => {
    Object.assign(globalThis, { __RATCHET_SCRIPT__: given });
  }, scripted);
}

// Hands a test build its team script before any page script runs (plan 04-01, D-40): the team plane
// then signs in and reads team data from the labeled scripted store, with no Firebase, instead of
// Auth and Firestore. Without one, a test build runs no team plane at all.
export async function teamScript(page: Page, value: TeamScript): Promise<void> {
  await page.addInitScript((given) => {
    Object.assign(globalThis, { __RATCHET_TEAM_SCRIPT__: given });
  }, value);
}

// The scripted team store's documents (path → fields) and its signed-in user, as every page of the
// context shares them; empty before any page has opened the store.
export function teamStore(page: Page): Promise<{
  user: { uid: string; isAnonymous: boolean } | null;
  docs: Record<string, Record<string, unknown>>;
}> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('ratchet-test:team');
    const parsed = raw === null ? null : (JSON.parse(raw) as { user?: unknown; docs?: unknown });
    return {
      user: (parsed?.user ?? null) as { uid: string; isAnonymous: boolean } | null,
      docs: (parsed?.docs ?? {}) as Record<string, Record<string, unknown>>,
    };
  });
}

// The scripted team store's documents, path → fields.
export async function teamDocs(page: Page): Promise<Record<string, Record<string, unknown>>> {
  return (await teamStore(page)).docs;
}

export type { TeamScript };

// Waits until the current ticket's draft is done (plan 03-12): every answered ticket drafts its
// reply after the answer, and a cloud draft joins the ticket's sends.
export async function draftDone(page: Page, timeout?: number): Promise<void> {
  await expect(
    page.getByRole('region', { name: 'Draft reply' }).getByRole('button', { name: /^Copy draft/ }),
  ).not.toHaveAttribute('aria-disabled', 'true', timeout === undefined ? {} : { timeout });
}

// The example bank's size, read from the app's own IndexedDB; call it only after the app has
// opened the database, so this never creates an empty one.
export function bankSize(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction('examples').objectStore('examples').count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => {
            db.close();
            reject(count.error);
          };
        };
      }),
  );
}

// The deployed cloud-only pass's judge token (D-33): this machine's App Check debug token for the
// web app, read from firebase-tools' configstore when the test runs, as a judge holds the one they
// were given. It goes only into Settings' Judge token field: never into a log, a file, a test title,
// a step name or an assertion message. Empty when this machine has none.
export function judgeToken(): string {
  return devTokenFor(APP_ID);
}

// "No part of the token": none of its 8-character windows appears in any of the texts. The count is
// of the texts that hold one, never their content, so a failing assertion cannot echo the token.
function windows(token: string): string[] {
  const size = Math.min(8, token.length);
  return Array.from({ length: token.length - size + 1 }, (_, at) => token.slice(at, at + size));
}

export function tokenLeaks(texts: readonly string[], token: string): number {
  const parts = windows(token);
  return texts.filter((text) => parts.some((part) => text.includes(part))).length;
}

// The page's whole text, hidden parts included, and every input's and text area's value.
export function pageTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    document.body.textContent ?? '',
    ...[
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'),
    ].map((field) => field.value),
  ]);
}

// Settings → Judge access, as a judge does it: the token into the password field, then "Save token
// and reload". A failure leaves the page blank and reports no detail, so no message or failure
// snapshot can hold the token. The field is gone once the token is in use.
export async function enterJudgeToken(page: Page, token: string): Promise<void> {
  await page.goto('/app/settings');
  const field = page.getByLabel('Judge token');
  await expect(field).toHaveAttribute('type', 'password');
  try {
    await field.fill(token);
    await page.getByRole('button', { name: 'Save token and reload' }).click();
    await expect(page.getByText('A judge token is in use.', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
  } catch {
    await page.goto('about:blank').catch(() => undefined);
    throw new Error('Saving the judge token in Settings did not finish.');
  }
  await expect(page.getByLabel('Judge token')).toHaveCount(0);
}
