import { test as base, expect, type Page } from '@playwright/test';
import type { RatchetScript } from '../../apps/web/src/app/scripted-model.ts';

// What the fake on-device model reports and streams. The default is a browser without Nano.
export type NanoConfig = { availability: string; chunks: string[]; delayMs: number };

// A fake Prompt API. Playwright serializes this function into each page, so it must stay
// self-contained. It drives the SDK's real on-device branch, which reads the global LanguageModel
// and calls availability, create, promptStreaming, prompt and destroy. The installed Chrome ships a
// real LanguageModel, and a throwaway profile may report the model downloadable, where one create()
// would start a 4 GB download; the fake replaces it before any page script runs (T-03-03).
export function fakeNano(cfg: NanoConfig) {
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
      availability: async () => cfg.availability,
      create: async (o?: { monitor?: (m: EventTarget) => void }) => {
        const m = new EventTarget();
        o?.monitor?.(m);
        for (const loaded of [0, 0.5, 1]) {
          m.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
        }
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

// Hands a test build its script before any page script runs (D-30): the Workspace then answers
// from the labeled scripted adapter, with no Firebase, instead of Gemini.
export async function script(page: Page, value: RatchetScript): Promise<void> {
  await page.addInitScript((scripted) => {
    Object.assign(globalThis, { __RATCHET_SCRIPT__: scripted });
  }, value);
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
