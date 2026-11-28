import type { StampsFile } from '@ratchet/router';
import { describe, expect, it } from 'vitest';
import { searchFor, viewFromSearch } from './lab-run.ts';
import {
  AXIS_TITLES,
  armState,
  basesSentences,
  cloudModelName,
  curveName,
  curveSubline,
  curveTooltip,
  deviceText,
  differsNotice,
  doneAnnouncement,
  doneStatus,
  failedCopy,
  hasShift,
  LAB_DESCRIPTION,
  legendStationLabel,
  multipleCaption,
  neededText,
  othersReason,
  playingRest,
  provenanceRows,
  replayingStatus,
  runDescription,
  runSummary,
  SHIFT_LABEL,
  STATE_COPY,
  STATE_TITLES,
  sheetName,
  spanLong,
  spanOf,
  stationLabel,
  summarySentence,
  tableCell,
  unreachableCopy,
} from './lab-text.ts';

const DEVICE = { cpu: 'Apple M4', model: 'Mac16,12', memBytes: 17179869184, macos: '26.5.2' };

function stamps(overrides: Partial<StampsFile> = {}): StampsFile {
  return {
    chrome: 'Google Chrome 157.0.8103.79',
    nano: '2025.8.8.1141 (v3Nano 2025.06.30.1229)',
    lockHash: 'a'.repeat(64),
    datasetHash: 'b'.repeat(64),
    at: '2026-11-21T22:30:07.416Z',
    device: DEVICE,
    nanoVersion: '2025.8.8.1141',
    nanoBase: 'v3Nano 2025.06.30.1229',
    ...overrides,
  };
}

describe('the head', () => {
  it('says what the lab does and that it touches nothing of the reader’s', () => {
    expect(LAB_DESCRIPTION).toBe(
      'Ratchet’s router replays recorded tickets here, on stores of its own. Nothing here touches your tickets or example bank.',
    );
  });

  it('prints the playing line from the stamps: the computer, Chrome, Nano and the night', () => {
    const start = stamps();
    const end = stamps({ at: '2026-11-22T02:08:12.796Z' });
    expect(playingRest({ start, end })).toBe(
      ' · Apple M4 Mac, 16 GB, macOS 26.5.2 · Google Chrome 157.0.8103.79 · Gemini Nano 2025.8.8.1141 · recorded Nov 21–22, 2026',
    );
  });

  it('leaves out a value the stamps do not carry, and invents none', () => {
    const start = stamps({ device: null, nanoVersion: null });
    expect(playingRest({ start, end: null })).toBe(
      ' · Google Chrome 157.0.8103.79 · recorded Nov 21, 2026',
    );
    expect(playingRest({ start: null, end: null })).toBe('');
  });
});

describe('spanOf', () => {
  it('sets a night across midnight as one range in UTC', () => {
    expect(spanOf('2026-11-21T22:30:07.416Z', '2026-11-22T02:08:12.796Z')).toBe('Nov 21–22, 2026');
  });

  it('names one day when the night stays within it, and both months across a month', () => {
    expect(spanOf('2026-11-21T01:00:00Z', '2026-11-21T05:00:00Z')).toBe('Nov 21, 2026');
    expect(spanOf('2026-11-30T23:00:00Z', '2026-12-01T01:00:00Z')).toBe('Nov 30 – Dec 1, 2026');
    expect(spanOf('2026-12-31T23:00:00Z', '2027-01-01T01:00:00Z')).toBe(
      'Dec 31, 2026 – Jan 1, 2027',
    );
  });

  it('is null for a start it cannot read', () => {
    expect(spanOf(null, null)).toBeNull();
    expect(spanOf('not a date', null)).toBeNull();
  });
});

describe('deviceText', () => {
  it('rounds the memory to whole gigabytes and names the Mac', () => {
    expect(deviceText(DEVICE)).toBe('Apple M4 Mac, 16 GB, macOS 26.5.2');
    expect(deviceText({ ...DEVICE, memBytes: 8 * 2 ** 30 })).toBe(
      'Apple M4 Mac, 8 GB, macOS 26.5.2',
    );
    expect(deviceText(null)).toBeNull();
  });
});

describe('the status and state lines', () => {
  it('names the ticket a replay is on, of its own count, never past either end', () => {
    expect(replayingStatus('Ratchet', 128, 300)).toBe('Replaying Ratchet · ticket 128 of 300');
    expect(replayingStatus('Ratchet', 0, 300)).toBe('Replaying Ratchet · ticket 1 of 300');
    expect(replayingStatus('Ratchet', 301, 300)).toBe('Replaying Ratchet · ticket 300 of 300');
  });

  it('gives an arm Waiting, then its ticket, then what it recorded', () => {
    expect(armState({ state: 'waiting' })).toBe('Waiting');
    expect(armState({ state: 'replaying', ticket: 5, total: 300 })).toBe(
      'Replaying · ticket 5 of 300',
    );
    expect(armState({ state: 'done', run: 'Arrival order' })).toBe('Recorded · Arrival order');
  });

  it('titles each way the replay data can be missing in plain words', () => {
    expect(STATE_TITLES['not-published']).toBe('The replay data isn’t published yet');
    expect(Object.values(STATE_TITLES).join(' ')).not.toMatch(/pack|digest|seed|zeroshot|stream/i);
  });
});

describe('the learning curve card', () => {
  it('prints the arrival-order sub-line: recorded, the order, and what a point covers', () => {
    expect(curveSubline('Arrival order')).toBe(
      'Recorded · Arrival order · each point covers the last 50 tickets',
    );
  });

  it('says the trust level needed as a percent without a trailing zero', () => {
    expect(neededText(0.9)).toBe('90%');
    expect(neededText(0.925)).toBe('92.5%');
  });

  it('names the shift and the station the way the legend and the band do', () => {
    expect(SHIFT_LABEL).toBe('Volt line from ticket 201');
    expect(stationLabel('90%', 128)).toBe('Trust reached 90% at ticket 128');
    expect(legendStationLabel('90%')).toBe('Ratchet’s trust reached 90%');
  });

  const last = { local: 33, window: 50, agree: 32, scored: 33 };

  it('summarizes Ratchet’s arrival-order replay in one sentence, every figure its own', () => {
    expect(
      summarySentence({
        name: 'Ratchet',
        local: 103,
        total: 300,
        needed: '90%',
        station: 128,
        last,
      }),
    ).toBe(
      'Ratchet’s local share was 103 of 300 tickets. Its trust reached the 90% needed at ticket 128, and over the last 50 tickets its local share was 33 of 50, with Nano matching 32 of 33 final answers.',
    );
  });

  it('leaves out the station when trust never reached the level, and reads a zero as observed', () => {
    expect(
      summarySentence({
        name: 'Ratchet',
        local: 0,
        total: 300,
        needed: '90%',
        station: null,
        last: { local: 0, window: 50, agree: 0, scored: 0 },
      }),
    ).toBe(
      'Ratchet’s local share was observed 0 in 300. Over the last 50 tickets its local share was observed 0 in 50, with nothing scored.',
    );
  });
});

describe('the states the replay data can be in (E22 to E24)', () => {
  it('says the replay data is not published, what the lab does, and what to do meanwhile', () => {
    expect(STATE_COPY['not-published']).toEqual({
      title: 'The replay data isn’t published yet',
      body: 'The lab replays Ratchet’s recorded answers on 300 synthetic support tickets. That data isn’t on this site yet, so there’s nothing to replay here.',
      meanwhile: 'Meanwhile, the Workspace’s sample tickets show Ratchet at work.',
      action: 'Open the Workspace',
    });
  });

  it('says a file did not match, in the manifest’s one sentence, with Try again', () => {
    expect(STATE_COPY.mismatch).toEqual({
      title: 'The replay data on this site doesn’t match its manifest',
      body: 'Ratchet checks every file before it replays anything, and one didn’t match, so nothing ran.',
      action: 'Try again',
    });
  });

  it('says the data could not be reached online, and that the lab waits for a connection offline', () => {
    expect(unreachableCopy(true)).toEqual({
      title: 'Ratchet couldn’t reach the replay data',
      body: 'Check your connection, then try again.',
      action: 'Try again',
    });
    expect(unreachableCopy(false)).toEqual({
      title: 'You’re offline',
      body: 'The lab loads its replay data when you reconnect.',
      action: null,
    });
  });

  it('holds no internal word in any card’s words, but the one manifest sentence', () => {
    const words = [
      STATE_COPY['not-published'],
      STATE_COPY.mismatch,
      unreachableCopy(true),
      unreachableCopy(false),
    ]
      .map((card) => Object.values(card).join(' '))
      .join(' ');
    expect(words).not.toMatch(/\bpack\b|digest|fingerprint|seed|zeroshot|stream|frozen|policy ID/i);
    expect(words.match(/manifest/g)).toHaveLength(1);
  });
});

describe('the method card', () => {
  const start = stamps();
  const end = stamps({ at: '2026-11-22T02:08:12.796Z' });

  it('lists where the replay was recorded, from the stamps and the cloud policy', () => {
    expect(provenanceRows({ start, end }, 'gemini-3.8-flash')).toEqual([
      ['Recorded on', 'Apple M4 (Mac16,12), 16 GB, macOS 26.5.2'],
      ['Browser', 'Google Chrome 157.0.8103.79'],
      ['On-device model', 'Gemini Nano 2025.8.8.1141 (base v3Nano 2025.06.30.1229)'],
      ['Cloud model', 'Gemini 3.8 Flash'],
      ['Recorded', 'Nov 21, 10:30 PM – Nov 22, 2:08 AM, 2026 (UTC)'],
      ['Tickets', 'ratchet-tickets-300 and 30 held-out tickets, synthetic'],
      ['Checked', 'every file matches the published list'],
    ]);
  });

  it('leaves out a row the stamps cannot fill, and invents none', () => {
    const rows = provenanceRows(
      { start: stamps({ device: null, nanoBase: null, chrome: null }), end: null },
      'gemini-3.8-flash',
    );
    expect(rows.map(([label]) => label)).toEqual([
      'On-device model',
      'Cloud model',
      'Recorded',
      'Tickets',
      'Checked',
    ]);
    expect(rows[0]).toEqual(['On-device model', 'Gemini Nano 2025.8.8.1141']);
  });

  it('names a cloud model as the dashboard does', () => {
    expect(cloudModelName('gemini-3.8-flash')).toBe('Gemini 3.8 Flash');
    expect(cloudModelName('gemini-3.5-flash-lite')).toBe('Gemini 3.5 Flash Lite');
  });

  it('writes the full night with both ends, in UTC', () => {
    expect(spanLong('2026-11-21T22:30:07.416Z', '2026-11-22T02:08:12.796Z')).toBe(
      'Nov 21, 10:30 PM – Nov 22, 2:08 AM, 2026 (UTC)',
    );
    expect(spanLong('2026-11-21T22:30:07.416Z', '2026-11-21T23:45:00Z')).toBe(
      'Nov 21, 10:30 PM – 11:45 PM, 2026 (UTC)',
    );
    expect(spanLong(null, null)).toBeNull();
  });

  it('says what the savings are priced at, and what the lead arm’s trust test scores', () => {
    expect(
      basesSentences({ pricedAt: '2026-11-21T22:30:07.416Z', baseline: null, preferShown: false }),
    ).toEqual([
      'Savings are estimated at list price on Nov 21, 2026.',
      'Ratchet scores Nano only on tickets whose similar past tickets agree on a category.',
    ]);
    expect(basesSentences({ pricedAt: null, baseline: null, preferShown: false })).toEqual([
      'Ratchet scores Nano only on tickets whose similar past tickets agree on a category.',
    ]);
  });

  it('compares the cloud calls with Always cloud’s replay once it is known, and scores Prefer on device', () => {
    expect(
      basesSentences({
        pricedAt: '2026-11-21T22:30:07.416Z',
        baseline: { calls: 306, tickets: 300, deadlineMs: 8000 },
        preferShown: true,
      }),
    ).toEqual([
      'Cloud calls are compared with Always cloud’s replay of the same tickets: 306 calls for 300 tickets, 6 of them retries after the 8 s deadline.',
      'Savings are estimated at list price on Nov 21, 2026.',
      'Ratchet scores Nano only on tickets whose similar past tickets agree on a category; Prefer on device is scored on every ticket Nano answered.',
    ]);
  });
});

// ---- The rest of the comparison (plan 05-05 Task 2; 05-UI-SPEC §7.1, §10.2, §10.3, §11 L1, L2, L6,
// §16 E25, E26) ----

const SHUFFLED = { local: 94, total: 300, station: 140, triage: { agree: 160, n: 166 } };
const ARRIVAL = { local: 103, total: 300, station: 128, triage: { agree: 160, n: 167 } };
const REPEAT = { local: 103, total: 300, station: 128, triage: { agree: 160, n: 167 } };

describe('the run views', () => {
  it('describes each run under the control row', () => {
    expect(runDescription('stream')).toBe(
      '300 tickets in the order they arrived. From ticket 201, the Volt product line arrives.',
    );
    expect(runDescription('shuffled')).toBe(
      'The same 300 tickets in a shuffled order, so the Volt tickets are spread through the run: Ratchet against Ratchet in arrival order.',
    );
    expect(runDescription('stream-repeat')).toBe(
      'Ratchet on a second recording of the same 300 tickets, against the first: how much Nano’s answers vary from one recording to the next.',
    );
  });

  it('disables the other five on the other runs, with the reason', () => {
    expect(othersReason('stream')).toBeNull();
    expect(othersReason('shuffled')).toBe('Only Ratchet was recorded in this order.');
    expect(othersReason('stream-repeat')).toBe('Only Ratchet was recorded twice.');
  });

  it('names the shuffled view’s two sheets and its axis, and draws no shift', () => {
    expect(sheetName('ratchet', 'shuffled', 'lead')).toBe('Ratchet · shuffled order');
    expect(sheetName('ratchet', 'shuffled', 'reference')).toBe('Ratchet · arrival order');
    expect(AXIS_TITLES.shuffled).toBe('Tickets, in shuffled order');
    expect(hasShift('shuffled')).toBe(false);
    expect(curveName('ratchet', 'stream-repeat', 'lead')).toBe('Second recording');
    expect(curveName('ratchet', 'stream-repeat', 'reference')).toBe('First recording');
  });

  it('sums up the shuffled order against the arrival order', () => {
    expect(runSummary('shuffled', SHUFFLED, ARRIVAL, '90%')).toBe(
      'In a shuffled order, Ratchet’s local share was 94 of 300 tickets (103 in arrival order). Its trust reached the 90% needed at ticket 140 (128 in arrival order).',
    );
  });

  it('sums up the second recording against the first', () => {
    expect(runSummary('stream-repeat', REPEAT, ARRIVAL, '90%')).toBe(
      'On a second recording, Ratchet’s local share was 103 of 300 tickets (103 on the first), with Nano matching 160 of 167 final answers (160 of 167).',
    );
  });
});

describe('the status line', () => {
  it('reads Done alone when the replay data lists no published digests', () => {
    expect(doneStatus({ failed: [], differs: [], matched: 0, shown: 6 })).toBe('Done');
  });

  it('counts the replays that match the published evaluation, of all the view shows', () => {
    expect(doneStatus({ failed: [], differs: [], matched: 6, shown: 6 })).toBe(
      'Done · 6 of 6 replays match the published evaluation',
    );
    expect(doneStatus({ failed: [], differs: [], matched: 3, shown: 3 })).toBe(
      'Done · 3 of 3 replays match the published evaluation',
    );
    expect(doneStatus({ failed: [], differs: [], matched: 1, shown: 1 })).toBe(
      'Done · 1 replay matches the published evaluation',
    );
  });

  // A replay the digests don't list is never counted as matched, so the count says of how many.
  it('says how many of the replays shown match when the digests list only some of them', () => {
    expect(doneStatus({ failed: [], differs: [], matched: 3, shown: 6 })).toBe(
      'Done · 3 of 6 replays match the published evaluation',
    );
    expect(doneStatus({ failed: [], differs: [], matched: 1, shown: 6 })).toBe(
      'Done · 1 of 6 replays match the published evaluation',
    );
  });

  it('names a replay that differs from the published evaluation', () => {
    expect(doneStatus({ failed: [], differs: ['Ratchet'], matched: 2, shown: 3 })).toBe(
      'Done · Ratchet differs from the published evaluation',
    );
    expect(
      doneStatus({ failed: [], differs: ['Ratchet', 'Always cloud'], matched: 1, shown: 3 }),
    ).toBe('Done · Ratchet and Always cloud differ from the published evaluation');
  });

  it('names a policy that couldn’t be replayed', () => {
    expect(doneStatus({ failed: ['Always cloud'], differs: [], matched: 2, shown: 3 })).toBe(
      'Done · Always cloud couldn’t be replayed',
    );
  });

  it('announces the end once, with the match count when there is one', () => {
    expect(doneAnnouncement(103, 300, 3)).toBe(
      'Replay done. Ratchet’s local share was 103 of 300 tickets. 3 of 3 replays match the published evaluation.',
    );
    expect(doneAnnouncement(103, 300, 0)).toBe(
      'Replay done. Ratchet’s local share was 103 of 300 tickets.',
    );
  });
});

describe('a pair that couldn’t be replayed (E25) and a replay that differs (E26)', () => {
  it('says a missing recording was never filled in, and offers no retry', () => {
    expect(failedCopy('miss')).toEqual({
      first:
        'Ratchet couldn’t replay this policy: a recorded answer was missing, so nothing was made up to fill it.',
      rest: 'The other policies are unaffected.',
      action: null,
    });
  });

  it('says an internal error hid the numbers, and offers Replay again', () => {
    expect(failedCopy('error')).toEqual({
      first: 'Ratchet hit an internal error replaying this policy, so its numbers aren’t shown.',
      rest: 'The other policies are unaffected.',
      action: 'Replay again',
    });
  });

  it('says which replay differs, keeps the numbers and offers a reload', () => {
    expect(differsNotice(['Ratchet'])).toEqual({
      first: 'This replay differs from Ratchet’s published evaluation for Ratchet.',
      rest: 'The numbers below come from this browser’s replay. Reload Ratchet to try again.',
      action: 'Reload Ratchet',
    });
    expect(differsNotice(['Ratchet', 'Prefer on device']).first).toBe(
      'This replay differs from Ratchet’s published evaluation for Ratchet and Prefer on device.',
    );
  });
});

describe('the URL', () => {
  it('reads the run and the other five from the query, anything else as arrival order', () => {
    expect(viewFromSearch('?run=shuffled')).toEqual({ view: 'shuffled', all: false });
    expect(viewFromSearch('?surface=panel&run=second')).toEqual({
      view: 'stream-repeat',
      all: false,
    });
    expect(viewFromSearch('?run=stream-repeat')).toEqual({ view: 'stream', all: false });
    expect(viewFromSearch('?all=1')).toEqual({ view: 'stream', all: true });
    expect(viewFromSearch('?run=shuffled&all=1')).toEqual({ view: 'shuffled', all: false });
    expect(viewFromSearch('')).toEqual({ view: 'stream', all: false });
  });

  it('writes the run and the other five, keeping the panel hint', () => {
    expect(searchFor('?surface=panel', 'shuffled', false)).toBe('?surface=panel&run=shuffled');
    expect(searchFor('?surface=panel&run=shuffled', 'stream', true)).toBe('?surface=panel&all=1');
    expect(searchFor('?all=1', 'stream-repeat', true)).toBe('?run=second');
    expect(searchFor('?run=second', 'stream', false)).toBe('');
  });
});

describe('the small multiples, the tables and the tooltip', () => {
  it('captions a small multiple with its share at ticket 300 beside Ratchet’s', () => {
    expect(multipleCaption('Tests, no examples', { k: 20, n: 50 }, { k: 33, n: 50 })).toBe(
      'Local share at ticket 300: 40.0% · Ratchet 66.0%',
    );
  });

  it('prints a table cell as its share over its count, or nothing scored', () => {
    expect(tableCell(33, 50)).toEqual(['66.0%', '(33 of 50)']);
    expect(tableCell(0, 50)).toEqual(['observed 0 in 50', '(0 of 50)']);
    expect(tableCell(4, 5)).toEqual(['4 of 5']);
    expect(tableCell(0, 0)).toEqual(['nothing scored']);
  });

  it('heads the tooltip with the ticket, then each arm’s values before its name', () => {
    const point = (index: number, local: number, agree: number, n: number) => ({
      index,
      ticketId: `R${String(index + 1).padStart(3, '0')}`,
      route: 'local' as const,
      source: 'on_device' as const,
      verified: true,
      localShare50: local,
      triageBound: null,
      triageN: 0,
      triageAgree50: { agree, n, rate: n === 0 ? null : agree / n, ci: [0, 1] as [number, number] },
    });
    expect(
      curveTooltip({
        ticket: 150,
        arms: [
          { name: 'Ratchet', point: point(149, 0.26, 13, 13) },
          { name: 'Always cloud', point: point(149, 0, 0, 0) },
        ],
        station: 128,
        needed: '90%',
        shift: true,
      }),
    ).toEqual([
      { text: 'Ticket 150 · R150', head: true },
      { text: '26.0% local share · 100.0% matched Ratchet' },
      { text: 'observed 0 in 50 local share · nothing scored Always cloud' },
    ]);
    const atStation = curveTooltip({
      ticket: 128,
      arms: [{ name: 'Ratchet', point: point(127, 0.02, 4, 5) }],
      station: 128,
      needed: '90%',
      shift: true,
    });
    expect(atStation.slice(1)).toEqual([
      { text: '2.0% local share · 4 of 5 matched Ratchet' },
      { text: 'Ratchet’s trust reached 90% here.', secondary: true },
    ]);
    const atShift = curveTooltip({
      ticket: 201,
      arms: [],
      station: 128,
      needed: '90%',
      shift: true,
    });
    expect(atShift.at(-1)).toEqual({ text: 'The Volt line arrives from here.', secondary: true });
  });
});
