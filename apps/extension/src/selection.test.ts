import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChromeLike } from './chrome-like.ts';
import { lineCount, readSelection } from './selection.ts';

type Injection = Parameters<ChromeLike['scripting']['executeScript']>[0];
type Answer = () => Promise<{ result?: unknown }[]>;

// A stand-in for chrome.scripting that records each injection and answers as the test says.
function fakeScripting(answer: Answer) {
  const injections: Injection[] = [];
  const api: Pick<ChromeLike, 'scripting'> = {
    scripting: {
      executeScript(injection) {
        injections.push(injection);
        return answer();
      },
    },
  };
  return { api, injections };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('lineCount', () => {
  it.each([
    { text: 'a\nb\r\nc', lines: 3 },
    { text: 'a\rb', lines: 2 },
    { text: 'a\n', lines: 2 },
    { text: 'a', lines: 1 },
    { text: '', lines: 0 },
  ])('counts $lines line(s) in $text', ({ text, lines }) => {
    expect(lineCount(text)).toBe(lines);
  });
});

describe('readSelection', () => {
  it("returns the clicked frame's selection with its line breaks, read by executeScript", async () => {
    const { api, injections } = fakeScripting(async () => [{ result: 'a\nb' }]);
    await expect(readSelection(api, 7, 3, 'a b')).resolves.toEqual({
      text: 'a\nb',
      via: 'executeScript',
    });
    expect(injections.map(({ target }) => target)).toEqual([{ tabId: 7, frameIds: [3] }]);
  });

  // EXT-02: the selection goes to the app exactly as the page held it. Line breaks of every kind, and
  // the blank lines and indentation between them, arrive byte for byte; nothing is trimmed,
  // normalised or joined, and a selection of only whitespace is still the page's text (the app says
  // the page sent none).
  it.each([
    { what: 'LF', text: 'Order late\n\nHi,\n  my order is late.\nThanks', lines: 5 },
    { what: 'CRLF', text: 'Order late\r\n\r\nHi,\r\n  my order is late.\r\nThanks', lines: 5 },
    { what: 'CR', text: 'Order late\r\rHi,\r  my order is late.\rThanks', lines: 5 },
    { what: 'a mix of all three', text: 'a\r\nb\rc\nd', lines: 4 },
    { what: 'blank lines at both ends', text: '\n\nhello\r\n', lines: 4 },
    { what: 'only whitespace', text: ' \t\r\n \n\r  ', lines: 4 },
  ])('hands over $what exactly as the page sent it', async ({ text, lines }) => {
    const { api } = fakeScripting(async () => [{ result: text }]);
    const read = await readSelection(api, 7, 3, 'the menu text');
    expect(read).toEqual({ text, via: 'executeScript' });
    expect(read.text).toBe(text);
    expect(lineCount(read.text)).toBe(lines);
  });

  it('reads the top frame when no frame is given', async () => {
    const { api, injections } = fakeScripting(async () => [{ result: 'a' }]);
    await readSelection(api, 7, undefined);
    expect(injections.map(({ target }) => target)).toEqual([{ tabId: 7, frameIds: [0] }]);
  });

  it.each<{ what: string; answer: Answer }>([
    { what: 'an empty result', answer: async () => [{ result: '' }] },
    {
      what: 'a null result, as from a cross-origin subframe',
      answer: async () => [{ result: null }],
    },
    { what: 'a result that is not text', answer: async () => [{ result: 42 }] },
    { what: 'no result', answer: async () => [] },
    {
      what: 'a rejection, as on a page the shell may not script',
      answer: () => Promise.reject(new Error('Cannot access contents of the page')),
    },
    {
      what: 'a synchronous throw',
      answer: () => {
        throw new TypeError('Error in invocation of scripting.executeScript');
      },
    },
  ])('falls back to selectionText on $what', async ({ answer }) => {
    const { api } = fakeScripting(answer);
    await expect(readSelection(api, 7, 3, 'a b')).resolves.toEqual({
      text: 'a b',
      via: 'selectionText',
    });
  });

  it('falls back to empty text when no fallback is given', async () => {
    const { api } = fakeScripting(async () => []);
    await expect(readSelection(api, 7, 0)).resolves.toEqual({ text: '', via: 'selectionText' });
  });

  it('injects a function that returns the page selection as text, or empty text without one', async () => {
    const { api, injections } = fakeScripting(async () => []);
    await readSelection(api, 7, 0);
    const func = injections[0]?.func;
    expect(func).toBeTypeOf('function');

    // Chrome serializes the function and runs it in the page; here it runs against a stand-in.
    vi.stubGlobal('getSelection', () => ({ toString: () => 'a\nb' }));
    expect(func?.()).toBe('a\nb');
    vi.stubGlobal('getSelection', () => null);
    expect(func?.()).toBe('');
  });
});
