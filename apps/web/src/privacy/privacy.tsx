// The privacy page (/app/privacy; 04-UI-SPEC §13 P1, P2, P6; D-35, D-38, PRIV-01): Read mode in
// the trial record's world. The h1, the lede that answers in three sentences, and one inventory
// table that says what Ratchet keeps, where, who can read it and how long it stays, grouped from
// this device outward, with this browser's own counts where they are cheap.
//
// A static page: its chunk imports no Firebase (tests/repo/metrics-isolation.test.ts walks its
// static imports), it boots no runtime and starts no team plane, and it works offline from the
// precache. The strip shows the lockup, the nav and the Menu with no on-device state, because this
// page never probes Nano. The table renders at once; only the live counts wait on IndexedDB.
import { useEffect, useState } from 'preact/hooks';
import { reportFailure } from '../platform/errors.ts';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { surfaceHint } from '../workspace/strip-items.ts';
import { type DeviceCounts, loadDeviceCounts } from './device-counts.ts';
import {
  COPY_DATE,
  INVENTORY,
  type InventoryGroup,
  type InventoryRow,
  type LiveCount,
  liveText,
  NOT_AVAILABLE,
} from './inventory.ts';
import './privacy.css';

// Where the live counts stand: reading, read, or storage that couldn't be opened.
export type DeviceRead =
  | { kind: 'loading' }
  | { kind: 'ready'; counts: DeviceCounts }
  | { kind: 'unavailable' };

// P1: the lede.
const LEDE =
  'Ratchet keeps ticket text in this browser. It goes to Google’s Gemini API only when an answer, a double-check, an urgency check or a draft runs in the cloud, and the answer’s receipt says when. Your team’s data in Firestore holds names, roles, invite codes, the team policy and counts, never ticket text or answers.';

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
      </td>
    </tr>
  );
}

// One place: its heading with the receipt's dot, its note, its rows. The id is the deep link.
function Group({ group, device }: { group: InventoryGroup; device: DeviceRead }) {
  return (
    <tbody id={group.id} class="inv-group">
      <tr class="inv-group-head">
        <th scope="rowgroup" colSpan={4}>
          {group.dot !== null && <span class={`inv-dot is-${group.dot}`} aria-hidden="true" />}
          {group.title}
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

function Inventory({ device }: { device: DeviceRead }) {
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
      {INVENTORY.map((group) => (
        <Group key={group.id} group={group} device={device} />
      ))}
    </table>
  );
}

// The page without its strip, from plain data: the lede, then the inventory.
export function PrivacyView({ device }: { device: DeviceRead }) {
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
        <Inventory device={device} />
      </div>
    </main>
  );
}

export function PrivacyPage() {
  const [device, setDevice] = useState<DeviceRead>({ kind: 'loading' });
  // Panel-only: the strip keeps the ?surface=panel hint on its links (§7).
  const [surface] = useState(() => surfaceHint(location.search));

  // This browser's own counts, read once when the page opens.
  useEffect(() => {
    let live = true;
    loadDeviceCounts().then(
      (counts) => {
        if (live) setDevice({ kind: 'ready', counts });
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

  return (
    <>
      <StatusStrip items={[]} page="privacy" surface={surface} />
      <PrivacyView device={device} />
    </>
  );
}
