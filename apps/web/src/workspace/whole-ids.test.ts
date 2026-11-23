// Order IDs in Ratchet's own labels stay whole (finish review L4): the ID is kept on one line, and
// the words around it are unchanged, so the label still reads, and is named, exactly as written.
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import { SAMPLES } from './samples.ts';
import { WholeIds } from './whole-ids.tsx';

describe('an order ID in a label never breaks at its hyphen', () => {
  test('the ID is kept whole and the words around it are unchanged', () => {
    expect(
      renderToString(h(WholeIds, { text: 'Marlow Canvas Duffel arrived torn (order NWO-58210)' })),
    ).toBe('Marlow Canvas Duffel arrived torn (order <span class="keep-whole">NWO-58210</span>)');
  });

  test('a label with no ID, or two, reads the same', () => {
    expect(renderToString(h(WholeIds, { text: 'Still waiting on my tent' }))).toBe(
      'Still waiting on my tent',
    );
    expect(renderToString(h(WholeIds, { text: 'NWO-1 and NWO-22' }))).toBe(
      '<span class="keep-whole">NWO-1</span> and <span class="keep-whole">NWO-22</span>',
    );
  });

  test('every sample subject keeps its text exactly', () => {
    for (const sample of SAMPLES) {
      const html = renderToString(h(WholeIds, { text: sample.subject }));
      expect(html.replace(/<[^>]+>/g, '')).toBe(
        sample.subject.replaceAll('&', '&amp;').replaceAll('<', '&lt;'),
      );
    }
  });
});
