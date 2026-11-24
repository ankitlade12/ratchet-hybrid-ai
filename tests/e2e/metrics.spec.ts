import type { Page } from '@playwright/test';
import { draftDone, expect, script, teamDocs, teamScript, teamStore, test } from './fixtures.ts';

// Plan 04-01's tracer in the test build (D-44): a first visit gets an invisible anonymous session and
// its sandbox, a copied sample becomes one reviewed ticket in the sandbox's hour documents through
// the recorder, the outbox and the flusher, and the dashboard shows it. Answers come from the labeled
// scripted adapter and team data from the scripted team store (D-30, D-40): no Gemini, no Firestore.
const TENT = JSON.stringify({
  category: 'shipping_delay',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: '',
  product: 'Bramble 2-Person Tent',
  customer_name: 'Theo Lindgren',
  amount: '',
});
// Nothing for the draft check to flag, so Copy copies at once.
const DRAFT = [
  'Hi Theo,',
  '',
  'I’m sorry your tent hasn’t arrived yet. Could you send me your order number so I can look it up?',
  '',
  'Best regards,',
  'Sam',
].join('\n');

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// Drafts count in their own hour and the review in its own (D-22, D-24), so a draft shown about 5.5 s
// before its Copy fell in the previous UTC hour about 1 run in 650, making two hourDetail documents
// and a third batch. The page's clock starts at half past the current hour and runs from there, as
// plan 04-02 pinned the rules tracer's reviews, so the run's seconds stay inside one hour.
const HOUR_MS = 3_600_000;
function halfPastTheHour(now: number): number {
  return Math.floor(now / HOUR_MS) * HOUR_MS + HOUR_MS / 2;
}

// The current tab's ticket row, read from the app's own IndexedDB.
function currentRow(page: Page): Promise<Record<string, unknown> | undefined> {
  return page.evaluate(
    () =>
      new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
        const open = indexedDB.open('ratchet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['meta', 'tickets']);
          const current = tx.objectStore('meta').get('current:tab');
          current.onsuccess = () => {
            const id = (current.result as { value?: string } | undefined)?.value;
            if (id === undefined) {
              db.close();
              resolve(undefined);
              return;
            }
            const row = tx.objectStore('tickets').get(id);
            row.onsuccess = () => {
              db.close();
              resolve(row.result as Record<string, unknown> | undefined);
            };
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
  );
}

test('a first visit gets a sandbox, and one copied sample reads “1 reviewed ticket” on the dashboard', async ({
  page,
}) => {
  await script(page, {
    availability: 'unavailable',
    calls: [
      { task: 'triage', tier: 'cloud', text: TENT, chunks: 3, delayMs: 50 },
      { task: 'draft', tier: 'cloud', text: DRAFT, chunks: 2, delayMs: 50 },
    ],
  });
  await teamScript(page, { identity: 'none' });
  await page.clock.install({ time: halfPastTheHour(Date.now()) });
  await page.goto('/app?sample=missing-order');

  // No account prompt: the anonymous session and its sandbox appear on their own, in one batch
  // with the lead membership and the pointer (D-01, D-07).
  await expect
    .poll(async () => {
      const { user, docs } = await teamStore(page);
      return user === null ? null : docs[`teams/${user.uid}`];
    })
    .toMatchObject({ name: 'Sandbox', sandbox: true });
  const { user } = await teamStore(page);
  const uid = user?.uid ?? '';
  expect(user?.isAnonymous).toBe(true);
  const docs = await teamDocs(page);
  expect(docs[`teams/${uid}/members/${uid}`]).toMatchObject({ role: 'lead', name: 'You' });
  expect(docs[`users/${uid}`]).toMatchObject({ teamId: uid });

  // Review the sample: Copy after the 5 s dwell finalizes it (D-23).
  const draft = page.getByRole('region', { name: 'Draft reply' });
  await draftDone(page);
  await page.waitForTimeout(5_500);
  await draft.getByRole('button', { name: /^Copy draft/ }).click();
  await expect(draft.getByRole('button', { name: 'Copied' })).toBeVisible();

  // The Copy record keeps numbers only: the edit ratio and the drafting tier (D-24).
  await expect.poll(async () => (await currentRow(page))?.state).toBe('finalized');
  const row = await currentRow(page);
  expect(row?.copies).toEqual([
    { at: expect.any(Number), counted: true, editRatio: 0, tier: 'cloud' },
  ]);
  await expect.poll(async () => (await currentRow(page))?.metricsSeq).toBeGreaterThan(0);

  await page.goto('/app/dashboard');
  await expect(page).toHaveTitle('Dashboard · Ratchet');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '1 reviewed ticket', exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText(/^Live · updated /)).toBeVisible();

  // The sandbox's hour holds the one reviewed ticket, and its receipt the two batches.
  const after = await teamDocs(page);
  const hours = Object.entries(after).filter(([path]) => path.startsWith(`teams/${uid}/hours/`));
  expect(hours).toHaveLength(1);
  expect(hours[0]?.[1]).toMatchObject({ v: 1, reviewed: 1, localOnly: 0 });
  const details = Object.entries(after).filter(([path]) =>
    path.startsWith(`teams/${uid}/hourDetail/`),
  );
  expect(details).toHaveLength(1);
  const receipts = Object.entries(after).filter(([path]) =>
    path.startsWith(`teams/${uid}/clients/`),
  );
  expect(receipts.map(([, data]) => data)).toEqual([{ uid, seq: 2 }]);
});
