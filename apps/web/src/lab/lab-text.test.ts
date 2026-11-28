import type { StampsFile } from '@ratchet/router';
import { describe, expect, it } from 'vitest';
import {
  armState,
  basesSentences,
  cloudModelName,
  curveSubline,
  deviceText,
  LAB_DESCRIPTION,
  legendStationLabel,
  neededText,
  playingRest,
  provenanceRows,
  replayingStatus,
  SHIFT_LABEL,
  STATE_COPY,
  STATE_TITLES,
  spanLong,
  spanOf,
  stationLabel,
  summarySentence,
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
      'Ratchet’s router replays recorded tickets here, or runs held-out ones live, on stores of its own. Nothing here touches your tickets or example bank.',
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
