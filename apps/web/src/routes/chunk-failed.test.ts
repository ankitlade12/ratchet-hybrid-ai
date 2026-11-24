import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import { ChunkFailed } from './chunk-failed.tsx';

// UI-SPEC E12 drawn to a string in Node: the strip over the critical notice's markup, whose styles
// the entry chunk carries, because a chunk that failed to load never brings its own (GSD UI audit
// item 2). The browser check, with the real failed chunk, is tests/e2e/workspace.spec.ts.
describe('the chunk-failed screen', () => {
  const html = (location: string) => {
    Object.assign(globalThis, { location: new URL(location) });
    return renderToString(h(ChunkFailed, {}));
  };

  test('draws the strip and a critical notice that is an alert', () => {
    const page = html('http://localhost/app');
    expect(page).toContain('<header class="status-strip">');
    expect(page).toContain('class="notice notice-critical"');
    expect(page).toContain('role="alert"');
    expect(page).toContain(
      '<strong class="notice-first">Ratchet couldn’t load this page.</strong>',
    );
    expect(page).toContain('Your tickets are safe on this device. Reload Ratchet to try again.');
    expect(page).toContain('>Reload Ratchet</button>');
  });

  test('draws the strip as the fixture form: no link or button that needs the failed chunk', () => {
    const page = html('http://localhost/app?surface=panel');
    const strip = page.slice(page.indexOf('<header'), page.indexOf('</header>'));
    expect(strip).not.toContain('<a ');
    expect(strip).not.toContain('<button');
  });
});
