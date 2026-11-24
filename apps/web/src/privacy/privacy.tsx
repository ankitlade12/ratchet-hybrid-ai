// The privacy page (/app/privacy; 04-UI-SPEC §13 P1 to P6; D-35, D-38, PRIV-01): Read mode in the
// trial record's world. The h1, the lede that answers in three sentences, and one inventory table
// that says what Ratchet keeps, where, who can read it and how long it stays, grouped from this
// device outward, with this browser's own counts where they are cheap; then Google's terms for
// cloud answers beside their sources, who processes data, and what a reader can do.
//
// A static page: its chunk imports no Firebase (tests/repo/metrics-isolation.test.ts walks its
// static imports), it boots no runtime and starts no team plane, and it works offline from the
// precache. This page never probes Nano, so its strip prints the on-device state only when another
// page of this tab or panel has already learned it (app/on-device-seen.ts): after any in-app
// arrival the strip has the same shape as the page before it, the Menu in the same place; after a
// cold load it prints none, never a guess (04-UI-SPEC Amendment 7). The table renders at once; only
// the live counts wait on IndexedDB, and the visitor's own sign-in case comes from the session kind
// the team plane left in meta.
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { onDeviceSeen } from '../app/on-device-seen.ts';
import { reportFailure } from '../platform/errors.ts';
import type { AuthKind } from '../team/auth-session.ts';
import { StatusStrip } from '../workspace/status-strip.tsx';
import {
  menuLinks,
  onDeviceItem,
  type StripPage,
  type StripSurface,
  settingsHref,
  surfaceHint,
} from '../workspace/strip-items.ts';
import { type DeviceCounts, loadDeviceFacts } from './device-counts.ts';
import {
  COPY_DATE,
  type InventoryGroup,
  type InventoryRow,
  inventoryFor,
  type LiveCount,
  liveText,
  NOT_AVAILABLE,
} from './inventory.ts';
import './privacy.css';

// Where the live counts stand: reading, read (with the kind of session this browser last held, when
// one was recorded), or storage that couldn't be opened.
export type DeviceRead =
  | { kind: 'loading' }
  | { kind: 'ready'; counts: DeviceCounts; authKind?: AuthKind | null }
  | { kind: 'unavailable' };

// P1: the lede.
const LEDE =
  'Ratchet keeps ticket text in this browser. It goes to Google’s Gemini API only when an answer, a double-check, an urgency check or a draft runs in the cloud, and the answer’s receipt says when. Your team’s data in Firestore holds names, roles, invite codes, the team policy and counts, never ticket text or answers.';

// The id P3 carries: the Gemini row's "Google's terms, below" and a reader's own link land on it.
const GOOGLE_TERMS = 'google-terms';

// A link to another site: it opens a new tab, so the side panel never leaves Ratchet, and says so in
// words a screen reader hears (UI-SPEC §9).
function ExternalLink({ href, children }: { href: string; children: ComponentChildren }) {
  return (
    <a class="text-button" href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <span class="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

// A link to a page of Ratchet's own, keeping the panel hint (§7).
function pageHref(page: StripPage, surface: StripSurface): string {
  return menuLinks('privacy', surface).find((link) => link.page === page)?.href ?? '/app';
}

// A live count's cell: a 13px skeleton bar while IndexedDB answers (the line keeps its height), then
// its words, or "not available right now" when storage couldn't be read.
function Live({ live, device }: { live: LiveCount; device: DeviceRead }) {
  if (device.kind === 'loading') {
    return (
      <span class="inv-count">
        <span class="skeleton-line inv-skeleton" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span class="inv-count">
      {device.kind === 'ready' ? liveText(live, device.counts) : NOT_AVAILABLE}
    </span>
  );
}

// In the panel each row is a stacked block and these labels name its facts; in the table the column
// heads do, and the labels are not drawn (privacy.css).
function Fact({ label, children }: { label: string; children: string }) {
  return (
    <>
      <span class="inv-label">{label}: </span>
      {children}
    </>
  );
}

function Row({ row, device }: { row: InventoryRow; device: DeviceRead }) {
  return (
    <tr class="inv-row">
      <th scope="row" class="inv-what">
        <strong class="inv-lead">{row.what[0]}</strong>
        {row.what[1]}
        {row.live !== undefined && (
          <>
            {' '}
            <Live live={row.live} device={device} />
          </>
        )}
      </th>
      <td class="inv-where">
        <Fact label="Kept">{row.where}</Fact>
      </td>
      <td class="inv-who">
        <Fact label="Who can read it">{row.who}</Fact>
      </td>
      <td class="inv-how">
        <Fact label="How long">{row.how}</Fact>
        {row.link !== undefined && (
          <>
            {' '}
            <a class="text-button" href={row.link.href}>
              {row.link.text}
            </a>
          </>
        )}
      </td>
    </tr>
  );
}

// One place: its heading with the receipt's dot, its note, its rows. The id is the deep link, and
// the group a link names is marked (privacy.css).
function Group({
  group,
  device,
  targeted,
}: {
  group: InventoryGroup;
  device: DeviceRead;
  targeted: boolean;
}) {
  return (
    <tbody id={group.id} class="inv-group" data-targeted={targeted ? 'true' : undefined}>
      <tr class="inv-group-head">
        <th scope="rowgroup" colSpan={4}>
          <span class="inv-group-title">
            {group.dot !== null && <span class={`inv-dot is-${group.dot}`} aria-hidden="true" />}
            {group.title}
          </span>
        </th>
      </tr>
      <tr class="inv-note">
        <td colSpan={4}>
          <p>{group.note}</p>
        </td>
      </tr>
      {group.rows.map((row) => (
        <Row key={row.id} row={row} device={device} />
      ))}
      {group.aside !== undefined && (
        <tr class="inv-aside">
          <td colSpan={4}>
            <p>{group.aside}</p>
          </td>
        </tr>
      )}
    </tbody>
  );
}

function Inventory({
  device,
  authKind,
  target,
}: {
  device: DeviceRead;
  authKind: AuthKind | null;
  target: string | null;
}) {
  return (
    <table class="inventory">
      <caption class="inventory-caption">
        <h2 class="privacy-heading">What Ratchet keeps, and where</h2>
      </caption>
      <thead>
        <tr>
          <th scope="col">What</th>
          <th scope="col">Where it’s kept</th>
          <th scope="col">Who can read it</th>
          <th scope="col">How long it stays</th>
        </tr>
      </thead>
      {inventoryFor(authKind).map((group) => (
        <Group key={group.id} group={group} device={device} targeted={group.id === target} />
      ))}
    </table>
  );
}

// P3: Google's terms for cloud answers, each claim with the page it comes from beside it (D-38). The
// 55 days are the usage policies' figure; the terms say "a limited period of time".
function GoogleTerms() {
  return (
    <section id={GOOGLE_TERMS} class="privacy-prose" aria-labelledby="google-terms-title">
      <h2 id="google-terms-title" class="privacy-heading">
        Google’s terms for cloud answers
      </h2>
      <p class="privacy-text">
        On the paid tier, Google doesn’t use prompts or responses to improve its products. Google
        keeps them for up to 55 days to detect abuse and for legal requirements, and may store them
        in any country where it has facilities.
      </p>
      <p class="privacy-sources">
        Sources:{' '}
        <ExternalLink href="https://ai.google.dev/gemini-api/terms">
          Gemini API Additional Terms of Service
        </ExternalLink>{' '}
        (effective March 23, 2026) and the{' '}
        <ExternalLink href="https://ai.google.dev/gemini-api/docs/usage-policies">
          Gemini API usage policies, “Abuse monitoring”
        </ExternalLink>
        .
      </p>
    </section>
  );
}

// P4: who processes data.
function Processors() {
  return (
    <section class="privacy-prose" aria-labelledby="processors-title">
      <h2 id="processors-title" class="privacy-heading">
        Who processes data
      </h2>
      <p class="privacy-text">
        Google runs everything Ratchet uses: Firebase Hosting, which serves Ratchet’s pages;
        Firebase Authentication; Cloud Firestore; Remote Config and Installations, which deliver
        Ratchet’s settings; App Check with reCAPTCHA Enterprise, which checks that requests come
        from Ratchet; and the Gemini API, through Firebase AI Logic. Ratchet runs no servers of its
        own and no analytics, and Firebase AI monitoring, which would log prompts, is off.
      </p>
      <p class="privacy-sources">
        reCAPTCHA Enterprise is covered by Google’s{' '}
        <ExternalLink href="https://policies.google.com/privacy">Privacy Policy</ExternalLink> and{' '}
        <ExternalLink href="https://policies.google.com/terms">Terms of Service</ExternalLink>.
      </p>
    </section>
  );
}

// P5: what a reader can do. A lead's limit is the Team page's own sentence, so "Leave a team" never
// promises what a lead can't do.
function WhatYouCanDo({ surface }: { surface: StripSurface }) {
  const team = pageHref('team', surface);
  return (
    <section class="privacy-prose" aria-labelledby="actions-title">
      <h2 id="actions-title" class="privacy-heading">
        What you can do
      </h2>
      <ul class="privacy-list">
        <li>Turn on Local only before triage, and that ticket’s text stays on this device.</li>
        <li>
          Exclude an example so Nano stops using it, or clear the example bank to delete every
          example, in{' '}
          <a class="text-button" href={settingsHref(surface, '#example-bank')}>
            Settings
          </a>
          .
        </li>
        <li>
          Sign out on the{' '}
          <a class="text-button" href={team}>
            Team page
          </a>
          , and clear this device’s example bank too if you like.
        </li>
        <li>
          Leave a team on the{' '}
          <a class="text-button" href={team}>
            Team page
          </a>
          . Counts already sent stay with the team. A lead can’t leave or hand over a team yet.
        </li>
      </ul>
    </section>
  );
}

// The page without its strip, from plain data: the lede, the inventory, then the reading column.
// `target` is the fragment the URL names; the group it names is marked.
export function PrivacyView({
  device,
  target = null,
  surface = 'tab',
}: {
  device: DeviceRead;
  target?: string | null;
  surface?: StripSurface;
}) {
  const authKind = device.kind === 'ready' ? (device.authKind ?? null) : null;
  return (
    <main class="privacy">
      <header class="privacy-head">
        <h1 class="privacy-title">Privacy</h1>
        <p class="privacy-lede">{LEDE}</p>
        <p class="privacy-updated">
          Updated <time dateTime={COPY_DATE.iso}>{COPY_DATE.text}</time>.
        </p>
      </header>
      <div class="privacy-sheet">
        <Inventory device={device} authKind={authKind} target={target} />
        <GoogleTerms />
        <Processors />
        <WhatYouCanDo surface={surface} />
      </div>
    </main>
  );
}

// The fragment the URL names, kept current. The router's own URL leaves the fragment out and
// leaves hash-only links to the browser, so the page listens for it: a link from another page
// arrives with it set, and a link on this one changes it.
function currentHash(): string {
  const raw = location.hash.slice(1);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function useHash(): string {
  const [hash, setHash] = useState(currentHash);
  useEffect(() => {
    const update = () => setHash(currentHash());
    update();
    addEventListener('hashchange', update);
    addEventListener('popstate', update);
    return () => {
      removeEventListener('hashchange', update);
      removeEventListener('popstate', update);
    };
  }, []);
  return hash;
}

export function PrivacyPage() {
  const [device, setDevice] = useState<DeviceRead>({ kind: 'loading' });
  // Panel-only: the strip and the page's own links keep the ?surface=panel hint (§7).
  const [surface] = useState(() => surfaceHint(location.search));
  const hash = useHash();

  // This browser's own facts, read once when the page opens.
  useEffect(() => {
    let live = true;
    loadDeviceFacts().then(
      ({ counts, authKind }) => {
        if (live) setDevice({ kind: 'ready', counts, authKind });
      },
      (error: unknown) => {
        reportFailure('privacy counts', error);
        if (live) setDevice({ kind: 'unavailable' });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // A link that names a part of this page lands on it: the router pushes a URL with a fragment
  // without scrolling, and a lazy page isn't there yet when the browser looks for the fragment on a
  // full load.
  useEffect(() => {
    if (hash !== '') document.getElementById(hash)?.scrollIntoView();
  }, [hash]);

  // Read in render, so a change reaches the open page: the on-device state another page of this tab or
  // panel learned, or nothing.
  const seen = onDeviceSeen.value;
  return (
    <>
      <StatusStrip
        items={seen === null ? [] : [onDeviceItem(seen, surface)]}
        page="privacy"
        surface={surface}
      />
      <PrivacyView device={device} target={hash === '' ? null : hash} surface={surface} />
    </>
  );
}
