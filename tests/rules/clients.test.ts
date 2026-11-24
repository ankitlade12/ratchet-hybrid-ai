// teams/{t}/clients/{clientId}: each device's flush receipt (D-18, D-27; research Pattern 2). It
// belongs to one uid, starts at seq 1 and rises by exactly 1 in the same batch as each hour document,
// so a batch that already committed is refused as a whole when sent again and the hour is left as it
// was. A member may read a receipt that does not exist yet (absent reads 0) and list the team's
// receipts. Denied cases first (D-20), then the allowed ones.
import { hourKey } from '@ratchet/router';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { batchOps } from '../../apps/web/src/metrics/flusher.ts';
import type { WriteOp } from '../../apps/web/src/platform/data-port.ts';
import {
  AGENT,
  allowed,
  CLIENT_ID,
  clearData,
  client,
  closeClients,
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

const RECEIPT = `teams/${TEAM}/clients/${CLIENT_ID}`;
const google = (uid: string) => portFor(client({ uid, provider: 'google.com' }));
let hour = hourKey(Date.now());

// The app's flush of one hours document with `reviewed` and the receipt at `seq`.
const flush = (seq: number, by: string = AGENT, clientId: string = CLIENT_ID, reviewed = 1) =>
  google(by).commit(
    batchOps({
      teamId: TEAM,
      part: 'hours',
      hourKey: hour,
      sent: { reviewed },
      clientId,
      uid: by,
      seq,
    }),
  );

const receiptOnly = (data: Record<string, string | number>, path = RECEIPT): WriteOp[] => [
  { op: 'set', path, data, merge: true },
];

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
  it('a batch sent again after it committed: refused whole, the hour unchanged', async () => {
    await allowed(flush(1));
    await allowed(flush(2, AGENT, CLIENT_ID, 5));
    await denied(flush(2, AGENT, CLIENT_ID, 5));
    expect((await read(`teams/${TEAM}/hours/${hour}`))?.reviewed).toBe(6);
    expect(await read(RECEIPT)).toEqual({ uid: AGENT, seq: 2 });
  });

  it('a seq that skips (4 after 2)', async () => {
    await allowed(flush(1));
    await allowed(flush(2));
    await denied(flush(4));
  });

  it('a first receipt that does not start at 1', async () => {
    await denied(flush(2));
  });

  it('a first receipt in another user’s name', async () => {
    await denied(google(AGENT).commit(receiptOnly({ uid: LEAD, seq: 1 })));
  });

  it('a member moving another uid’s receipt', async () => {
    await allowed(flush(1, AGENT));
    await denied(google(LEAD).commit(receiptOnly({ seq: 2 })));
  });

  it('a receipt changing its uid', async () => {
    await allowed(flush(1, AGENT));
    await denied(google(AGENT).commit(receiptOnly({ uid: LEAD, seq: 2 })));
  });

  it('a receipt with an extra key holding ticket-like text', async () => {
    await denied(google(AGENT).commit(receiptOnly({ uid: AGENT, seq: 1, note: TICKET_TEXT })));
  });

  it('a client ID that is not ID-shaped', async () => {
    await denied(flush(1, AGENT, 'short'));
    await denied(flush(1, AGENT, 'has spaces in it, too many'));
  });

  it('an outsider’s receipt in the team', async () => {
    await denied(flush(1, OUTSIDER));
  });

  it('deleting a receipt', async () => {
    await allowed(flush(1, AGENT));
    await denied(google(AGENT).commit([{ op: 'delete', path: RECEIPT }]));
  });

  it('reading another uid’s receipt', async () => {
    await allowed(flush(1, AGENT));
    await denied(google(LEAD).get(RECEIPT));
  });

  it('an outsider listing the team’s receipts', async () => {
    await denied(google(OUTSIDER).query(`teams/${TEAM}/clients`, []));
  });
});

describe('allowed', () => {
  it('reading this device’s receipt before its first flush: absent, not denied', async () => {
    expect(await allowed(google(AGENT).get(RECEIPT))).toBeNull();
  });

  it('a first flush creates the receipt at 1; each later one moves it by exactly 1', async () => {
    await allowed(flush(1));
    expect(await allowed(google(AGENT).get(RECEIPT))).toEqual({ uid: AGENT, seq: 1 });
    await allowed(flush(2));
    await allowed(flush(3));
    expect(await read(RECEIPT)).toEqual({ uid: AGENT, seq: 3 });
    expect((await read(`teams/${TEAM}/hours/${hour}`))?.reviewed).toBe(3);
  });

  it('members listing the team’s receipts (devices reporting)', async () => {
    await allowed(flush(1, AGENT));
    await allowed(flush(1, LEAD, 'lead_client_0123456789'));
    const listed = await allowed(google(LEAD).query(`teams/${TEAM}/clients`, []));
    expect(listed.map((entry) => entry.data.uid).sort()).toEqual([AGENT, LEAD].sort());
  });
});
