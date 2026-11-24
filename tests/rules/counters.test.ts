// teams/{t}/hours/{h} and hourDetail/{h}: the team's hourly counts (D-15 to D-18, D-22). Members add
// to them, every key on every write (dense), integers only, increase only and within each key's
// per-write cap, under a schema version of 1, for an hour no more than 30 days back or one hour
// ahead; nobody deletes them, and only members read them. The largest document of each kind passes
// at every cap on create and on update (Pitfall 1: the expression budget). Each batch is the app's
// own (flusher.ts batchOps): one hour document and the device's receipt. Denied cases first (D-20),
// then the allowed ones.
import { CAPS, type CounterPart, hourKey, PART_KEYS } from '@ratchet/router';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { batchOps } from '../../apps/web/src/metrics/flusher.ts';
import type { PortValue, WriteOp } from '../../apps/web/src/platform/data-port.ts';
import {
  AGENT,
  allowed,
  CLIENT_ID,
  clearData,
  client,
  closeClients,
  DAY_MS,
  denied,
  LEAD,
  loadRules,
  OUTSIDER,
  portFor,
  read,
  seedTeam,
  TEAM,
  TICKET_TEXT,
} from './helpers.ts';

const HOUR_MS = 3_600_000;
// The current hour, fixed per test so a case never straddles an hour boundary.
let hour = hourKey(Date.now());
const google = (uid: string) => portFor(client({ uid, provider: 'google.com' }));

// Every key of a part at its cap: the largest legitimate write.
const atCaps = (part: CounterPart) =>
  Object.fromEntries(PART_KEYS[part].map((key) => [key, CAPS[key]]));

// The app's batch for one hour document, with its hour document's fields changed by `edit`.
function batch(
  part: CounterPart,
  hour: string,
  sent: Record<string, number>,
  seq: number,
  edit: (data: Record<string, PortValue>) => void = () => {},
  by: string = AGENT,
): WriteOp[] {
  const [doc, receipt] = batchOps({
    teamId: TEAM,
    part,
    hourKey: hour,
    sent,
    clientId: CLIENT_ID,
    uid: by,
    seq,
  });
  if (doc?.op !== 'set' || receipt === undefined)
    throw new Error('expected the hour document first');
  const data = { ...doc.data };
  edit(data);
  return [{ ...doc, data }, receipt];
}

const flush = (ops: WriteOp[], by: string = AGENT) => google(by).commit(ops);

beforeAll(async () => {
  await loadRules();
});
beforeEach(async () => {
  hour = hourKey(Date.now());
  await clearData();
  await seedTeam();
});
afterAll(async () => {
  await closeClients();
});

describe('denied', () => {
  for (const part of ['hours', 'hourDetail'] as const) {
    const key = PART_KEYS[part][0];
    const repeated = part === 'hours' ? 'callTriage' : 'drRegenDev';

    it(`${part}: one key at its cap + 1 on create`, async () => {
      await denied(flush(batch(part, hour, { [repeated]: CAPS[repeated] + 1 }, 1)));
    });

    it(`${part}: one key at its cap + 1 on update`, async () => {
      await allowed(flush(batch(part, hour, { [key]: 1 }, 1)));
      await denied(flush(batch(part, hour, { [key]: CAPS[key] + 1 }, 2)));
    });

    it(`${part}: a counter lowered by an increment of -1`, async () => {
      await allowed(flush(batch(part, hour, { [key]: 3 }, 1)));
      await denied(flush(batch(part, hour, { [key]: -1 }, 2)));
      expect((await read(`teams/${TEAM}/${part}/${hour}`))?.[key]).toBe(3);
    });

    it(`${part}: a counter lowered by a plain set`, async () => {
      await allowed(flush(batch(part, hour, { [key]: 3 }, 1)));
      await denied(
        flush(
          batch(part, hour, {}, 2, (data) => {
            data[key] = 1;
          }),
        ),
      );
    });

    it(`${part}: a value that is not a whole number`, async () => {
      await denied(flush(batch(part, hour, { [key]: 0.5 }, 1)));
      await allowed(flush(batch(part, hour, { [key]: 1 }, 1)));
      await denied(flush(batch(part, hour, { [key]: 0.5 }, 2)));
    });

    it(`${part}: an extra integer key`, async () => {
      await denied(
        flush(
          batch(part, hour, { [key]: 1 }, 1, (data) => {
            data.extraCounter = { $increment: 1 };
          }),
        ),
      );
    });

    it(`${part}: an extra key holding ticket-like text`, async () => {
      await denied(
        flush(
          batch(part, hour, { [key]: 1 }, 1, (data) => {
            data.note = TICKET_TEXT;
          }),
        ),
      );
    });

    it(`${part}: a schema version other than 1`, async () => {
      await denied(
        flush(
          batch(part, hour, { [key]: 1 }, 1, (data) => {
            data.v = 2;
          }),
        ),
      );
    });

    it(`${part}: a sparse create (three keys) under dense rules`, async () => {
      const [, receipt] = batch(part, hour, {}, 1);
      const three = PART_KEYS[part].slice(0, 3);
      await denied(
        flush([
          {
            op: 'set',
            path: `teams/${TEAM}/${part}/${hour}`,
            data: { v: 1, ...Object.fromEntries(three.map((k) => [k, { $increment: 1 }])) },
            merge: true,
          },
          receipt as WriteOp,
        ]),
      );
    });

    it(`${part}: an hour that starts two hours ahead`, async () => {
      await denied(flush(batch(part, hourKey(Date.now() + 2 * HOUR_MS), { [key]: 1 }, 1)));
    });

    it(`${part}: an hour 31 days back`, async () => {
      await denied(flush(batch(part, hourKey(Date.now() - 31 * DAY_MS), { [key]: 1 }, 1)));
    });

    it(`${part}: an impossible date whose key passes the pattern (Feb 30)`, async () => {
      await denied(flush(batch(part, '2026023010', { [key]: 1 }, 1)));
    });

    it.each(['2026-11-22T1', '2026112224', '2026130110', '20261122', 'abcdefghij', '2026112210x'])(
      `${part}: the malformed hour key %s`,
      async (malformed) => {
        await denied(flush(batch(part, malformed, { [key]: 1 }, 1)));
      },
    );

    it(`${part}: an outsider’s write`, async () => {
      await denied(
        flush(
          batch(part, hour, { [key]: 1 }, 1, () => {}, OUTSIDER),
          OUTSIDER,
        ),
      );
    });

    it(`${part}: a member deleting an hour document`, async () => {
      await allowed(flush(batch(part, hour, { [key]: 1 }, 1)));
      await denied(google(LEAD).commit([{ op: 'delete', path: `teams/${TEAM}/${part}/${hour}` }]));
    });

    it(`${part}: an outsider reading the team’s hours`, async () => {
      await allowed(flush(batch(part, hour, { [key]: 1 }, 1)));
      await denied(google(OUTSIDER).get(`teams/${TEAM}/${part}/${hour}`));
      await denied(google(OUTSIDER).query(`teams/${TEAM}/${part}`, []));
    });
  }
});

describe('allowed', () => {
  for (const part of ['hours', 'hourDetail'] as const) {
    const key = PART_KEYS[part][0];

    it(`${part}: the largest document (${PART_KEYS[part].length} keys) at every cap, on create and then on update`, async () => {
      await allowed(flush(batch(part, hour, atCaps(part), 1)));
      await allowed(flush(batch(part, hour, atCaps(part), 2)));
      const doc = await read(`teams/${TEAM}/${part}/${hour}`);
      for (const k of PART_KEYS[part]) expect(doc?.[k], k).toBe(2 * CAPS[k]);
      expect(doc?.v).toBe(1);
    });

    it(`${part}: a first flush creates the document, a second adds to it`, async () => {
      await allowed(flush(batch(part, hour, { [key]: 1 }, 1)));
      await allowed(flush(batch(part, hour, { [key]: 5 }, 2)));
      expect((await read(`teams/${TEAM}/${part}/${hour}`))?.[key]).toBe(6);
    });

    it(`${part}: the next hour (clock skew)`, async () => {
      await allowed(flush(batch(part, hourKey(Date.now() + HOUR_MS), { [key]: 1 }, 1)));
    });

    it(`${part}: a late flush to an hour 29 days back`, async () => {
      await allowed(flush(batch(part, hourKey(Date.now() - 29 * DAY_MS), { [key]: 1 }, 1)));
    });

    it(`${part}: members listing the range’s hours by document ID`, async () => {
      const back = hourKey(Date.now() - 6 * DAY_MS);
      await allowed(flush(batch(part, hourKey(Date.now() - 10 * DAY_MS), { [key]: 1 }, 1)));
      await allowed(flush(batch(part, hour, { [key]: 2 }, 2)));
      for (const member of [LEAD, AGENT]) {
        const listed = await allowed(
          google(member).query(`teams/${TEAM}/${part}`, [['__name__', '>=', back]]),
        );
        expect(listed.map((doc) => [doc.id, doc.data[key]])).toEqual([[hour, 2]]);
      }
    });
  }
});
