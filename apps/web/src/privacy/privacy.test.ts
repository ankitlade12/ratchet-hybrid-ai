import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import type { DeviceCounts } from './device-counts.ts';
import { INVENTORY } from './inventory.ts';
import { type DeviceRead, PrivacyView } from './privacy.tsx';

// The privacy page drawn from plain data (04-UI-SPEC §13 P1, P2, P6; UIC E15), to a string in Node:
// the lede, the inventory's places, rows and live counts, and the states of those counts. The rest
// of the page, and the strip, are checked in the browser (tests/e2e/privacy.spec.ts).
const plain = (text: string): string => text.replaceAll('’', "'");

function render(device: DeviceRead): string {
  return renderToString(h(PrivacyView, { device }));
}

// The page's words with its markup taken out.
function words(html: string): string {
  return plain(html.replace(/<[^>]+>/g, ''));
}

const COUNTS: DeviceCounts = {
  examples: 42,
  tickets: 7,
  checks: 3,
  waiting: { reviewed: 12, onlyLaterUpdates: false },
};
const READY: DeviceRead = { kind: 'ready', counts: COUNTS };
const ROWS = INVENTORY.flatMap((group) => group.rows);

describe('P1: the frame', () => {
  const html = render(READY);

  test('the h1 is "Privacy"', () => {
    expect(html).toContain('<h1 class="privacy-title">Privacy</h1>');
  });

  test('the lede answers in three sentences, in the spec’s words', () => {
    expect(words(html)).toContain(
      "Ratchet keeps ticket text in this browser. It goes to Google's Gemini API only when an answer, a double-check, an urgency check or a draft runs in the cloud, and the answer's receipt says when. Your team's data in Firestore holds names, roles, invite codes, the team policy and counts, never ticket text or answers.",
    );
  });

  test('"Updated {copyDate}." follows it, as a date a reader can parse', () => {
    expect(html).toContain('<time datetime="2026-11-25">Nov 25, 2026</time>');
    expect(words(html)).toContain('Updated Nov 25, 2026.');
  });
});

describe('P2: the inventory', () => {
  const html = render(READY);

  test('is captioned, as a table with the spec’s four columns', () => {
    expect(html).toContain('<caption class="inventory-caption">');
    expect(html).toContain('<h2 class="privacy-heading">What Ratchet keeps, and where</h2>');
    const heads = [...html.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map((match) =>
      plain(match[1] ?? ''),
    );
    expect(heads).toEqual(['What', "Where it's kept", 'Who can read it', 'How long it stays']);
  });

  test('draws one group per place, each its own deep link, in order from this device outward', () => {
    expect([...html.matchAll(/<tbody id="([^"]+)" class="inv-group">/g)].map((m) => m[1])).toEqual([
      'on-this-device',
      'firestore',
      'gemini',
      'account',
    ]);
    const headings = [...html.matchAll(/<th scope="rowgroup"[^>]*>(.*?)<\/th>/g)].map((m) =>
      plain((m[1] ?? '').replace(/<[^>]+>/g, '')),
    );
    expect(headings).toEqual([
      'On this device',
      "In your team's Firestore",
      "Sent to Google's Gemini API",
      'Your account',
    ]);
  });

  test('puts the device dot on the first group and the cloud dot on the Gemini group, and no other', () => {
    expect(html.match(/inv-dot is-device/g)).toHaveLength(1);
    expect(html.match(/inv-dot is-cloud/g)).toHaveLength(1);
    const groups = html.split('<tbody ').slice(1);
    expect(groups[0]).toContain('inv-dot is-device');
    expect(groups[2]).toContain('inv-dot is-cloud');
    // The dots are drawings: the words beside them carry the meaning.
    expect(html).toContain('<span class="inv-dot is-device" aria-hidden="true">');
  });

  test('every row is a row header and three cells, 16 rows in all', () => {
    const rows = html.split('<tr class="inv-row">').slice(1);
    expect(rows).toHaveLength(ROWS.length);
    expect(ROWS).toHaveLength(16);
    for (const row of rows) {
      const body = row.split('</tr>')[0] ?? '';
      expect(body.match(/<th scope="row"/g)).toHaveLength(1);
      expect(body.match(/<td class="inv-(?:where|who|how)">/g)).toHaveLength(3);
    }
  });

  test('a row’s name is printed in 600, and the rest of its words follow it as written', () => {
    expect(html).toContain(
      '<strong class="inv-lead">Example bank</strong>: reviewed tickets’ text',
    );
    expect(html).toContain('<strong class="inv-lead">Counts waiting to send to your team</strong>');
  });

  test('prints every fact of every row', () => {
    const text = words(html);
    for (const row of ROWS) {
      expect(text, row.id).toContain(plain(row.what[0] + row.what[1]));
      expect(text, row.id).toContain(plain(row.where));
      expect(text, row.id).toContain(plain(row.who));
      expect(text, row.id).toContain(plain(row.how));
    }
  });

  test('in the panel each row’s facts carry labels, which the table’s column heads replace', () => {
    expect(html.match(/<span class="inv-label">Kept: <\/span>/g)).toHaveLength(ROWS.length);
    expect(html.match(/<span class="inv-label">Who can read it: <\/span>/g)).toHaveLength(
      ROWS.length,
    );
    expect(html.match(/<span class="inv-label">How long: <\/span>/g)).toHaveLength(ROWS.length);
  });

  test('the on-device AI note is a row after the first group’s rows', () => {
    const first = html.split('<tbody ')[1] ?? '';
    expect(first.indexOf('inv-aside')).toBeGreaterThan(first.lastIndexOf('<tr class="inv-row">'));
    expect(words(first)).toContain('On-device AI: Gemini Nano runs inside Chrome on this computer');
  });
});

describe('P2 and P6: live counts', () => {
  test('read, they print their words under their rows', () => {
    const text = words(render(READY));
    expect(text).toContain('42 examples now');
    expect(text).toContain('7 tickets now');
    expect(text).toContain('3 waiting now');
    expect(text).toContain('12 waiting now');
    expect(text).not.toContain('not available right now');
  });

  test('a count of 0 reads "none yet"', () => {
    const zero: DeviceRead = {
      kind: 'ready',
      counts: {
        examples: 0,
        tickets: 0,
        checks: 0,
        waiting: { reviewed: 0, onlyLaterUpdates: false },
      },
    };
    const html = render(zero);
    expect(html.match(/<span class="inv-count">none yet<\/span>/g)).toHaveLength(4);
  });

  test('while IndexedDB answers, only the four live counts show skeleton bars, hidden from readers', () => {
    const html = render({ kind: 'loading' });
    expect(
      html.match(/<span class="skeleton-line inv-skeleton" aria-hidden="true">/g),
    ).toHaveLength(4);
    // The table is there at once, whole: every row and every fact.
    expect(html.split('<tr class="inv-row">')).toHaveLength(ROWS.length + 1);
    expect(words(html)).toContain('Until you clear the example bank in Settings');
    expect(words(html)).not.toMatch(/\bnow\b|none yet|not available/);
  });

  test('when storage can’t be read, the four cells say so and the table still renders every row', () => {
    const html = render({ kind: 'unavailable' });
    expect(html.match(/<span class="inv-count">not available right now<\/span>/g)).toHaveLength(4);
    expect(html.split('<tr class="inv-row">')).toHaveLength(ROWS.length + 1);
    expect(html).not.toContain('inv-skeleton');
  });

  test('one count that couldn’t be read leaves the rest of its place alone', () => {
    const html = render({ kind: 'ready', counts: { ...COUNTS, examples: null } });
    expect(html.match(/not available right now/g)).toHaveLength(1);
    expect(words(html)).toContain('7 tickets now');
  });
});
