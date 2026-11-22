import { test as base, expect } from '@playwright/test';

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
