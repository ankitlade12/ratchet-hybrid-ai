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

function render(
  device: DeviceRead,
  props: { target?: string | null; surface?: 'panel' | 'tab' } = {},
): string {
  return renderToString(h(PrivacyView, { device, ...props }));
}

// The page's words with its markup taken out.
function words(html: string): string {
  return plain(html.replace(/<[^>]+>/g, ''));
}

// The same, with each block's end a space, so sentences from different blocks stay apart.
function prose(html: string): string {
  return plain(
    html
      .replace(/<\/(?:p|h1|h2|li|td|th|tr|section|header)>/g, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' '),
  );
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

// The section of the page under a heading, from its opening tag to its closing one.
function sectionUnder(html: string, heading: string): string {
  const at = html.indexOf(`>${heading}</h2>`);
  if (at < 0) return '';
  const start = html.lastIndexOf('<section', at);
  return html.slice(start, html.indexOf('</section>', at) + '</section>'.length);
}

// An <a> element's whole opening tag, by the words inside it.
function link(html: string, label: string): string {
  const at = html.indexOf(label);
  if (at < 0) return '';
  const start = html.lastIndexOf('<a ', at);
  return html.slice(start, html.indexOf('>', start) + 1);
}

describe('P3: Google’s terms for cloud answers (id google-terms)', () => {
  const html = render(READY);
  const section = sectionUnder(html, 'Google’s terms for cloud answers');

  test('is its own section under its own heading, and its id is the deep link', () => {
    expect(section).toContain('id="google-terms"');
    expect(section).toContain('<h2 id="google-terms-title" class="privacy-heading">');
    expect(section).toContain('aria-labelledby="google-terms-title"');
  });

  test('states the paid tier’s terms in the spec’s words', () => {
    expect(words(section)).toContain(
      "On the paid tier, Google doesn't use prompts or responses to improve its products. Google keeps them for up to 55 days to detect abuse and for legal requirements, and may store them in any country where it has facilities.",
    );
  });

  test('names both sources beside the claim, each a link to its own page', () => {
    expect(section).toContain('href="https://ai.google.dev/gemini-api/terms"');
    expect(section).toContain('href="https://ai.google.dev/gemini-api/docs/usage-policies"');
    expect(words(section)).toContain(
      'Sources: Gemini API Additional Terms of Service (opens in a new tab) (effective March 23, 2026) and the Gemini API usage policies, “Abuse monitoring” (opens in a new tab).',
    );
  });

  test('the sentence comes before its sources', () => {
    expect(section.indexOf('Google keeps them for up to 55 days')).toBeGreaterThan(-1);
    expect(section.indexOf('Sources:')).toBeGreaterThan(
      section.indexOf('Google keeps them for up to 55 days'),
    );
  });
});

describe('the Gemini row’s link to P3', () => {
  test('“Google’s terms, below” follows its how-long words, and is an in-page link', () => {
    const html = render(READY);
    const tag = link(html, 'Google’s terms, below');
    expect(tag).toContain('href="#google-terms"');
    expect(tag).not.toContain('target=');
    const gemini = html.slice(
      html.indexOf('<tbody id="gemini"'),
      html.indexOf('<tbody id="account"'),
    );
    expect(gemini.indexOf('Google’s terms, below')).toBeGreaterThan(
      gemini.indexOf('it isn’t used to improve Google’s products.'),
    );
  });
});

describe('P4: who processes data', () => {
  const html = render(READY);
  const section = sectionUnder(html, 'Who processes data');

  test('names every Google processor, then the servers and analytics Ratchet runs none of', () => {
    expect(words(section)).toContain(
      "Google runs everything Ratchet uses: Firebase Hosting, which serves Ratchet's pages; Firebase Authentication; Cloud Firestore; Remote Config and Installations, which deliver Ratchet's settings; App Check with reCAPTCHA Enterprise, which checks that requests come from Ratchet; and the Gemini API, through Firebase AI Logic. Ratchet runs no servers of its own and no analytics, and Firebase AI monitoring, which would log prompts, is off.",
    );
  });

  test('says how reCAPTCHA Enterprise is covered, with Google’s own two pages', () => {
    expect(words(section)).toContain(
      'reCAPTCHA Enterprise is covered by Google’s Privacy Policy (opens in a new tab) and Terms of Service (opens in a new tab).',
    );
    expect(section).toContain('href="https://policies.google.com/privacy"');
    expect(section).toContain('href="https://policies.google.com/terms"');
  });
});

describe('P5: what you can do', () => {
  const html = render(READY);
  const section = sectionUnder(html, 'What you can do');

  test('lists four things, each in the spec’s words', () => {
    const items = [...section.matchAll(/<li>(.*?)<\/li>/g)].map((m) =>
      plain((m[1] ?? '').replace(/<[^>]+>/g, '')),
    );
    expect(items).toEqual([
      "Turn on Local only before triage, and that ticket's text stays on this device.",
      'Exclude an example so Nano stops using it, or clear the example bank to delete every example, in Settings.',
      "Sign out on the Team page, and clear this device's example bank too if you like.",
      "Leave a team on the Team page. Counts already sent stay with the team. A lead can't leave or hand over a team yet.",
    ]);
  });

  test('links Settings’ example bank and the Team page', () => {
    expect(link(section, 'Settings</a>')).toContain('href="/app/settings#example-bank"');
    expect(section.match(/href="\/app\/team"/g)).toHaveLength(2);
  });

  test('in the panel every link keeps the panel hint, so the panel never leaves Ratchet’s own pages', () => {
    const panel = sectionUnder(render(READY, { surface: 'panel' }), 'What you can do');
    expect(panel).toContain('href="/app/settings?surface=panel#example-bank"');
    expect(panel.match(/href="\/app\/team\?surface=panel"/g)).toHaveLength(2);
  });
});

describe('external links keep the side panel on Ratchet (UI-SPEC §9)', () => {
  const html = render(READY);
  const anchors = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
  const external = anchors.filter((tag) => /href="https:/.test(tag));

  test('the page links four other sites, and each opens a new tab without handing over the opener', () => {
    expect(external.map((tag) => /href="([^"]+)"/.exec(tag)?.[1])).toEqual([
      'https://ai.google.dev/gemini-api/terms',
      'https://ai.google.dev/gemini-api/docs/usage-policies',
      'https://policies.google.com/privacy',
      'https://policies.google.com/terms',
    ]);
    for (const tag of external) {
      expect(tag).toContain('target="_blank"');
      expect(tag).toContain('rel="noopener noreferrer"');
    }
  });

  test('each says so in words a screen reader hears, visually hidden', () => {
    const hidden = html.match(
      /<span class="visually-hidden"> \(opens in a new tab\)<\/span><\/a>/g,
    );
    expect(hidden ?? []).toHaveLength(4);
  });

  test('no link to a page of Ratchet’s own opens a new tab', () => {
    const own = anchors.filter((tag) => !/href="https:/.test(tag));
    expect(own.length).toBeGreaterThan(0);
    for (const tag of own) expect(tag).not.toContain('target=');
  });
});

describe('the visitor’s own case (UIC E15 partial)', () => {
  const rows = (html: string, group: string): string[] => {
    const start = html.indexOf(`<tbody id="${group}"`);
    const part = html.slice(start, html.indexOf('</tbody>', start));
    return [...part.matchAll(/<strong class="inv-lead">([^<]*)<\/strong>/g)].map((m) => m[1] ?? '');
  };

  test('an anonymous visitor’s account group opens with the anonymous account ID', () => {
    const html = render({ kind: 'ready', counts: COUNTS, authKind: 'anonymous' });
    expect(rows(html, 'account')).toEqual(['An anonymous account ID', 'With Google sign-in']);
  });

  test('a Google visitor’s opens with the Google account', () => {
    const html = render({ kind: 'ready', counts: COUNTS, authKind: 'google' });
    expect(rows(html, 'account')).toEqual(['With Google sign-in', 'An anonymous account ID']);
  });

  test('with no session known, and while the counts load, the spec’s order stands', () => {
    expect(rows(render({ kind: 'ready', counts: COUNTS, authKind: null }), 'account')).toEqual([
      'An anonymous account ID',
      'With Google sign-in',
    ]);
    expect(rows(render({ kind: 'loading' }), 'account')).toEqual([
      'An anonymous account ID',
      'With Google sign-in',
    ]);
    expect(rows(render({ kind: 'unavailable' }), 'account')).toEqual([
      'An anonymous account ID',
      'With Google sign-in',
    ]);
  });

  test('the sign-in session row speaks to the visitor’s own case', () => {
    const anon = words(render({ kind: 'ready', counts: COUNTS, authKind: 'anonymous' }));
    expect(anon).toContain('Your sign-in session: an account ID');
    expect(anon).not.toContain('with Google sign-in, your name, email and photo link');
    const google = words(render({ kind: 'ready', counts: COUNTS, authKind: 'google' }));
    expect(google).toContain(
      'Your sign-in session: an account ID, your name, email and photo link',
    );
    expect(google).toContain('How long: Until you sign out.');
  });
});

describe('deep links (§7.1, §13 P6)', () => {
  const flagged = (html: string): string[] =>
    [...html.matchAll(/<tbody id="([^"]+)" class="inv-group" data-targeted="true">/g)].map(
      (m) => m[1] ?? '',
    );

  test('every group is a deep link: #on-this-device, #firestore, #gemini and #account', () => {
    for (const id of ['on-this-device', 'firestore', 'gemini', 'account']) {
      expect(flagged(render(READY, { target: id })), id).toEqual([id]);
    }
  });

  test('only the group the URL names is marked, and nothing is marked without one', () => {
    expect(flagged(render(READY, { target: 'gemini' }))).toEqual(['gemini']);
    expect(flagged(render(READY))).toEqual([]);
    expect(flagged(render(READY, { target: null }))).toEqual([]);
  });

  test('a name that isn’t a group marks none: #google-terms is its own section, and the rest nothing', () => {
    expect(flagged(render(READY, { target: 'google-terms' }))).toEqual([]);
    expect(flagged(render(READY, { target: 'nonsense' }))).toEqual([]);
  });

  test('the marked group heading is the one that carries the title, so the mark sits on the words', () => {
    const html = render(READY, { target: 'gemini' });
    const gemini = html.slice(
      html.indexOf('<tbody id="gemini"'),
      html.indexOf('<tbody id="account"'),
    );
    expect(gemini).toContain('<span class="inv-group-title">');
    expect(words(gemini)).toContain('Sent to Google’s Gemini API');
  });
});

describe('the page’s voice (04-UI-SPEC §18.2; T-04-20)', () => {
  const text = prose(render(READY));

  test('“never” appears only where it is enforced: the lede and Firestore’s note, which the rules and a test keep', () => {
    const sentences = text.split(/(?<=[.;])\s+/).filter((sentence) => /\bnever\b/i.test(sentence));
    expect(sentences).toEqual([
      "Your team's data in Firestore holds names, roles, invite codes, the team policy and counts, never ticket text or answers.",
      'Ticket text and answers are never stored here.',
    ]);
  });

  test('no compliance claim and no promise of protection', () => {
    expect(text).not.toMatch(
      /\b(?:guarantee[sd]?|compliant|compliance|GDPR|HIPAA|SOC ?2|secure|encrypted|anonymi[sz]ed|safe)\b/i,
    );
  });

  test('“can’t delete … yet” is said wherever there is no deletion path, in plain words', () => {
    expect(text.match(/can't delete/g)).toHaveLength(5);
  });

  test('every claim about Google cites a page beside it: the terms sentence and the reCAPTCHA line both carry links', () => {
    expect(sectionUnder(render(READY), 'Google’s terms for cloud answers')).toContain('<a ');
    expect(sectionUnder(render(READY), 'Who processes data')).toContain('<a ');
  });
});
