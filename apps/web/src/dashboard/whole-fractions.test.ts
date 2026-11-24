import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import { WholeFractions } from './whole-fractions.tsx';

const draw = (text: string) => renderToString(h(WholeFractions, { text }));

describe('a fraction in parentheses stays on one line', () => {
  test('wraps each "(a of n)" in the keep-whole span and leaves the rest as text', () => {
    expect(draw('Local share went from 40% (12 of 30) to 61% (25 of 41). Agreement was 96%.')).toBe(
      'Local share went from 40% <span class="keep-whole">(12 of 30)</span> to 61% <span class="keep-whole">(25 of 41)</span>. Agreement was 96%.',
    );
  });

  test('takes a thousands separator, and changes no word', () => {
    const text = '52% (1,116 of 12,221)';
    expect(draw(text).replace(/<[^>]+>/g, '')).toBe(text);
    expect(draw(text)).toContain('<span class="keep-whole">(1,116 of 12,221)</span>');
  });

  test('leaves other parentheses and plain text alone', () => {
    expect(draw('half within 6 s (n=132)')).toBe('half within 6 s (n=132)');
    expect(draw('observed 0 in 12')).toBe('observed 0 in 12');
    expect(draw('')).toBe('');
  });
});
