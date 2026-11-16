import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ShellApi } from './background.ts';

// A stand-in for the two chrome APIs the shell uses, recording every listener it registers and
// every panel behavior it sets. Like chrome outside an extension, it has no runtime.id.
function fakeChrome() {
  const listeners: (() => void)[] = [];
  const behaviors: unknown[] = [];
  const api: ShellApi = {
    runtime: {
      onInstalled: {
        addListener(listener) {
          listeners.push(listener);
        },
      },
    },
    sidePanel: {
      setPanelBehavior(behavior) {
        behaviors.push(behavior);
        return Promise.resolve();
      },
    },
  };
  return { api, listeners, behaviors };
}

// Evaluates background.ts afresh under the globals the test has set.
async function importBackground() {
  vi.resetModules();
  return import('./background.ts');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('background', () => {
  it('importing it outside an extension does not throw and registers nothing', async () => {
    expect(globalThis).not.toHaveProperty('chrome');
    await expect(importBackground()).resolves.toHaveProperty('registerShell');

    // A chrome object without runtime.id, as on an ordinary web page, is no extension either.
    const fake = fakeChrome();
    vi.stubGlobal('chrome', fake.api);
    await importBackground();
    expect(fake.listeners).toEqual([]);
  });

  it('registerShell registers one onInstalled listener that opens the panel on the action click', async () => {
    const { registerShell } = await importBackground();
    const fake = fakeChrome();

    registerShell(fake.api);
    expect(fake.listeners).toHaveLength(1);
    expect(fake.behaviors).toEqual([]);

    fake.listeners[0]?.();
    expect(fake.behaviors).toEqual([{ openPanelOnActionClick: true }]);
  });
});
