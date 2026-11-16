import type { Surface } from '../../platform/embed.ts';
import { type CheckOutcome, withTimeout } from '../run.ts';

// D-15 check 1: a marker written in the tab is read in the panel, and the reverse after the tab
// reloads. Raw IndexedDB, because idb arrives in Phase 2.
const DB_NAME = 'ratchet-day0';
const STORE = 'kv';
const KEY = 'markers';
const SURFACES: readonly Surface[] = ['tab', 'panel', 'other'];

export type Marker = { runId: string; at: number };
export type Markers = Partial<Record<Surface, Marker>>;

// What one page found before writing its own entry.
export type MarkersSeen = {
  sawTab: boolean;
  tabRunId: string | null;
  tabAgeMs: number | null;
  sawPanel: boolean;
  panelRunId: string | null;
  panelAgeMs: number | null;
};

// Reads the stored map before this page's entry replaces its own surface's, so a tab page's
// panelRunId names the last panel page that wrote before it loaded.
export function summarizeMarkers(
  existing: unknown,
  surface: Surface,
  now: number,
  runId: string,
): { seen: MarkersSeen; markers: Markers } {
  const markers = readMarkers(existing);
  const { tab, panel } = markers;
  return {
    seen: {
      sawTab: tab !== undefined,
      tabRunId: tab?.runId ?? null,
      tabAgeMs: tab === undefined ? null : now - tab.at,
      sawPanel: panel !== undefined,
      panelRunId: panel?.runId ?? null,
      panelAgeMs: panel === undefined ? null : now - panel.at,
    },
    markers: { ...markers, [surface]: { runId, at: now } },
  };
}

// The stored value is outside data: anything that is not a marker is left out.
function readMarkers(value: unknown): Markers {
  const markers: Markers = {};
  if (typeof value !== 'object' || value === null) return markers;
  const entries: [string, unknown][] = Object.entries(value);
  for (const [key, marker] of entries) {
    const surface = SURFACES.find((s) => s === key);
    if (surface !== undefined && isMarker(marker)) {
      markers[surface] = { runId: marker.runId, at: marker.at };
    }
  }
  return markers;
}

function isMarker(value: unknown): value is Marker {
  return (
    typeof value === 'object' &&
    value !== null &&
    'runId' in value &&
    typeof value.runId === 'string' &&
    'at' in value &&
    // Number.isFinite never coerces: it is false for anything but a finite number.
    Number.isFinite(value.at)
  );
}

export async function checkIdbMarker(
  surface: Surface,
  runId: string,
  now: () => number = Date.now,
): Promise<CheckOutcome> {
  const seen = await withTimeout(updateMarkers(surface, runId, now), 10_000, 'idb-marker');
  return { ok: true, detail: { wrote: true, ...seen } };
}

async function updateMarkers(
  surface: Surface,
  runId: string,
  now: () => number,
): Promise<MarkersSeen> {
  const db = await openDatabase();
  try {
    return await readThenWrite(db, surface, runId, now);
  } finally {
    db.close();
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// One readwrite transaction, so a tab and a panel loading at once cannot both read the old map.
function readThenWrite(
  db: IDBDatabase,
  surface: Surface,
  runId: string,
  now: () => number,
): Promise<MarkersSeen> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    let seen: MarkersSeen | undefined;
    const read = store.get(KEY);
    read.onsuccess = () => {
      const summary = summarizeMarkers(read.result, surface, now(), runId);
      seen = summary.seen;
      store.put(summary.markers, KEY);
    };
    transaction.oncomplete = () =>
      seen ? resolve(seen) : reject(new Error('idb-marker: nothing was read'));
    transaction.onabort = () => reject(transaction.error ?? new Error('idb-marker: aborted'));
  });
}
