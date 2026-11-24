import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import { BankSection } from './bank-section.tsx';

// Settings S7, Privacy (04-UI-SPEC §14), and S3's anchor (§13 P5; plan 04-07): the card that leads
// to the privacy page, and the id the page's "Settings" link lands on. S7 is imported inside each
// test, so a module still to be written fails the test, not the file.
const section = async (surface: 'panel' | 'tab') => {
  const { PrivacySection } = await import('./privacy-section.tsx');
  return renderToString(h(PrivacySection, { surface }));
};

describe('S7: Privacy', () => {
  test('is a section titled “Privacy”, at the card title’s size, with its line', async () => {
    const html = await section('tab');
    expect(html).toContain('class="card settings-section"');
    expect(html).toMatch(/<h2 id="[^"]+" class="card-title">Privacy<\/h2>/);
    expect(html).toContain(
      '<p class="settings-line">What Ratchet stores where, who can read it and how long it stays.</p>',
    );
  });

  test('is labelled by its title, so it is a region named “Privacy”', async () => {
    const html = await section('tab');
    const labelled = /aria-labelledby="([^"]+)"/.exec(html)?.[1];
    expect(labelled).toBeDefined();
    expect(html).toContain(`id="${labelled}"`);
  });

  test('ends with the text button “Read the privacy page”, a link to /app/privacy', async () => {
    const html = await section('tab');
    expect(html).toContain('<a class="text-button" href="/app/privacy">Read the privacy page</a>');
  });

  test('in the panel the link keeps the panel hint', async () => {
    const html = await section('panel');
    expect(html).toContain(
      '<a class="text-button" href="/app/privacy?surface=panel">Read the privacy page</a>',
    );
  });

  test('is an in-app link: it opens no new tab', async () => {
    expect(await section('tab')).not.toContain('target=');
  });
});

describe('S3: the example bank’s anchor', () => {
  test('the section carries id="example-bank", the privacy page’s way to it', () => {
    const html = renderToString(h(BankSection, { runtime: null, changes: 0, onChanged() {} }));
    expect(html).toContain('id="example-bank"');
    expect(html).toContain('class="card settings-section"');
  });
});
