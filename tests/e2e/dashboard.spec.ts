import type { Page } from '@playwright/test';
import { expect, script, type TeamScript, teamScript, test } from './fixtures.ts';

// The dashboard in the test build (04-UI-SPEC §11; DASH-01, DASH-02, PRIV-03): seven days of a
// sandbox's hour documents, seeded in the scripted team store, read through the same listeners the
// app uses on Firestore. The page's clock is pinned to Sunday, Nov 22, 9:30 AM in Chicago, so every
// date it prints is fixed. Answers come from the labeled scripted adapter; no Gemini, no Firestore.

const NOW = Date.parse('2026-11-22T15:30:00Z');
const DAY = 86_400_000;
const LEAD_UID = 'leadUid'.padEnd(28, '0');
const LEAD = { uid: LEAD_UID, isAnonymous: true, displayName: null };

test.use({ timezoneId: 'America/Chicago' });

type Counts = Record<string, number>;

// A visitor's sandbox as the first visit leaves it, plus its hour documents.
function sandbox(
  hours: Record<string, Counts>,
  details: Record<string, Counts> = {},
): NonNullable<TeamScript['docs']> {
  const docs: NonNullable<TeamScript['docs']> = {
    [`teams/${LEAD_UID}`]: {
      name: 'Sandbox',
      createdBy: LEAD_UID,
      createdAt: NOW - 9 * DAY,
      sandbox: true,
    },
    [`teams/${LEAD_UID}/members/${LEAD_UID}`]: {
      role: 'lead',
      joinedAt: NOW - 9 * DAY,
      name: 'You',
    },
    [`users/${LEAD_UID}`]: { teamId: LEAD_UID, updatedAt: NOW - 9 * DAY },
  };
  for (const [key, counts] of Object.entries(hours)) {
    docs[`teams/${LEAD_UID}/hours/${key}`] = { v: 1, ...counts };
  }
  for (const [key, counts] of Object.entries(details)) {
    docs[`teams/${LEAD_UID}/hourDetail/${key}`] = { v: 1, ...counts };
  }
  return docs;
}

// Seven days in Chicago (UTC−6): one hour each at 10 AM (16:00 UTC), two this morning, and nothing
// on Nov 18 and 19. 221 reviewed tickets: 116 by Nano on its own, 16 unverified, 89 in the cloud;
// 132 never sent at review, 4 of them sent later.
const WEEK: Record<string, Counts> = {
  '2026111616': {
    reviewed: 30,
    byNanoV: 12,
    byNanoU: 3,
    byCloud: 15,
    triAgNanoV: 12,
    triAgNanoU: 2,
    triAgCloud: 15,
    finConfirmed: 10,
    finCorrected: 1,
    neverSent: 15,
  },
  '2026111716': {
    reviewed: 40,
    byNanoV: 20,
    byNanoU: 4,
    byCloud: 16,
    triAgNanoV: 20,
    triAgNanoU: 3,
    triAgCloud: 15,
    finConfirmed: 12,
    finCorrected: 2,
    neverSent: 24,
    afterSent: 1,
  },
  '2026112016': {
    reviewed: 50,
    byNanoV: 26,
    byNanoU: 4,
    byCloud: 20,
    triAgNanoV: 26,
    triAgNanoU: 3,
    triAgCloud: 19,
    finConfirmed: 15,
    finCorrected: 2,
    neverSent: 30,
    afterSent: 2,
  },
  '2026112116': {
    reviewed: 60,
    byNanoV: 33,
    byNanoU: 3,
    byCloud: 24,
    triAgNanoV: 33,
    triAgNanoU: 2,
    triAgCloud: 23,
    finConfirmed: 20,
    finCorrected: 2,
    neverSent: 36,
    afterSent: 1,
  },
  '2026112214': {
    reviewed: 25,
    byNanoV: 15,
    byNanoU: 1,
    byCloud: 9,
    triAgNanoV: 15,
    triAgNanoU: 1,
    triAgCloud: 8,
    finConfirmed: 8,
    finCorrected: 1,
    neverSent: 16,
  },
  '2026112215': {
    reviewed: 16,
    byNanoV: 10,
    byNanoU: 1,
    byCloud: 5,
    triAgNanoV: 10,
    triAgNanoU: 1,
    triAgCloud: 5,
    finConfirmed: 5,
    neverSent: 11,
  },
};

// A judge's sandbox after one copied sample answered and drafted in the cloud (SS4-05).
const ONE_SAMPLE: Record<string, Counts> = {
  '2026112215': {
    reviewed: 1,
    byCloud: 1,
    triAgCloud: 1,
    callTriage: 1,
    callDraft: 1,
    baseTriage: 1,
    baseDraft: 1,
    costMicro: 2_483,
    baseCostMicro: 2_483,
  },
};

async function openDashboard(page: Page, docs: TeamScript['docs'], path = '/app/dashboard') {
  await page.clock.install({ time: NOW });
  await script(page, { availability: 'unavailable', calls: [] });
  await teamScript(page, { identity: LEAD, docs });
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
}

const main = (page: Page) => page.locator('main');
const record = (page: Page) => main(page).locator('.count-record');
const timeline = (page: Page) => main(page).locator('section.timeline');

for (const viewport of [
  { width: 360, height: 800 },
  { width: 1280, height: 800 },
]) {
  test.describe(`at ${viewport.width} × ${viewport.height}`, () => {
    test.use({ viewport });

    test('the count record: the title, both arms side by side with their percentages and n', async ({
      page,
    }) => {
      await openDashboard(page, sandbox(WEEK));
      await expect(
        record(page).getByRole('heading', { name: '221 reviewed tickets', exact: true }),
      ).toBeVisible();
      await expect(record(page).getByText('Nov 16 – 22', { exact: true })).toBeVisible();
      await expect(
        record(page).getByText('70 confirmed · 8 corrected · 143 copied', { exact: true }),
      ).toBeVisible();

      const who = record(page).getByRole('heading', { name: 'Who answered', exact: true });
      const where = record(page).getByRole('heading', { name: 'Where the text went', exact: true });
      const whoBox = await who.boundingBox();
      const whereBox = await where.boundingBox();
      // Side by side at every width: the same row, "Who answered" first.
      expect(whoBox && whereBox && Math.abs(whoBox.y - whereBox.y)).toBeLessThan(2);
      expect(whoBox && whereBox && whereBox.x > whoBox.x + whoBox.width).toBe(true);

      const lines = record(page).locator('.arm-line');
      await expect(lines).toHaveText([
        '132 answered on device · 60%',
        '89 answered in the cloud · 40%',
        /^128 never left the device · 58%/,
        '93 sent to the cloud · 42%',
      ]);
      await expect(
        record(page).getByText('116 on its own · 16 unverified', { exact: true }),
      ).toBeVisible();
      await expect(record(page).getByText('After review: 4 sent to the cloud later')).toBeVisible();
      await expect(
        record(page).getByRole('link', { name: 'What Ratchet stores where' }),
      ).toHaveAttribute('href', '/app/privacy');

      // Nothing on the page scrolls sideways.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });
}

test.describe('the timeline (D4, §10.3)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('its summary sentence, its legend, and the table view by hour, newest first', async ({
    page,
  }) => {
    await openDashboard(page, sandbox(WEEK));
    await expect(
      timeline(page).getByText(
        'Local share went from 40% on Nov 16 (12 of 30) to 61% on Nov 22 (25 of 41). Agreement was 96% (213 of 221) over all reviewed tickets.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(timeline(page).getByText('Shaded: each day’s likely range')).toBeVisible();
    await expect(
      timeline(page).getByText('Marker size: tickets that hour: 1–4 · 5–9 · 10–19 · 20+'),
    ).toBeVisible();
    // The SVG is hidden from screen readers; the day labels sit in the band above the plot.
    const svg = timeline(page).locator('svg.timeline-svg');
    await expect(svg).toHaveAttribute('aria-hidden', 'true');
    await expect(svg.locator('text', { hasText: 'Nov 16' })).toHaveCount(1);
    await expect(svg.locator('rect.timeline-marker.is-local')).toHaveCount(6);
    await expect(svg.locator('polygon.timeline-marker.is-agree')).toHaveCount(6);
    await expect(svg.locator('text', { hasText: 'Local share' })).toHaveCount(1);

    const toggle = timeline(page).getByRole('button', { name: 'Show as table' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    const table = timeline(page).getByRole('table', { name: 'Local share and agreement by hour' });
    await expect(table).toBeVisible();
    await expect(table.locator('thead th')).toHaveText([
      'Hour',
      'Reviewed',
      'Local share',
      'Agreement',
    ]);
    const rows = table.locator('tbody tr');
    await expect(rows).toHaveCount(6);
    await expect(rows.first()).toHaveText(
      ['Sun, Nov 22 · 9–10 AM', '16', '63% (10 of 16)', '100% (16 of 16)'].join(''),
    );
    await expect(rows.last()).toHaveText(
      ['Mon, Nov 16 · 10–11 AM', '30', '40% (12 of 30)', '97% (29 of 30)'].join(''),
    );
    await expect(timeline(page).getByRole('button', { name: 'Hide table' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  test('the pointer’s tooltip snaps to the nearest hour and names it, then leaves', async ({
    page,
  }) => {
    await openDashboard(page, sandbox(WEEK));
    const hit = timeline(page).locator('rect.timeline-hit');
    await hit.scrollIntoViewIfNeeded();
    const box = await hit.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) return;
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
    const tip = timeline(page).locator('.chart-tooltip');
    await expect(tip).toHaveAttribute('aria-hidden', 'true');
    await expect(tip.locator('.chart-tooltip-line')).toHaveText([
      'Sun, Nov 22 · 9–10 AM',
      '63% local share (10 of 16)',
      '100% agreement (16 of 16)',
      'That day: 61% local share (25 of 41) · 98% agreement (40 of 41)',
    ]);
    await page.mouse.move(box.x + box.width / 2, box.y - 40);
    await expect(tip).toHaveCount(0);
  });
});

test.describe('a judge’s sandbox after one copied sample (SS4-05)', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test('“1 reviewed ticket”, both device arms “observed 0 in 1”, and fractions', async ({
    page,
  }) => {
    await openDashboard(page, sandbox(ONE_SAMPLE));
    await expect(
      record(page).getByRole('heading', { name: '1 reviewed ticket', exact: true }),
    ).toBeVisible();
    await expect(record(page).locator('.arm-line')).toHaveText([
      'Answered on device: observed 0 in 1',
      '1 of 1 answered in the cloud',
      /^Never left the device: observed 0 in 1/,
      '1 of 1 sent to the cloud',
    ]);
    await expect(
      timeline(page).getByText('On Nov 22, local share was observed 0 in 1 and agreement 1 of 1.', {
        exact: true,
      }),
    ).toBeVisible();
  });
});

test.describe('the range (D1, §7.1)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('“Last 30 days” keeps the panel hint, puts ?range=30 in the URL, and spans 30 days', async ({
    page,
  }) => {
    await openDashboard(page, sandbox(WEEK), '/app/dashboard?surface=panel');
    const range = main(page).getByRole('group', { name: 'Range' });
    await expect(range.getByRole('radio', { name: 'Last 7 days' })).toBeChecked();
    await range.getByText('Last 30 days', { exact: true }).click();
    await expect(range.getByRole('radio', { name: 'Last 30 days' })).toBeChecked();
    await expect.poll(() => new URL(page.url()).searchParams.get('range')).toBe('30');
    expect(new URL(page.url()).searchParams.get('surface')).toBe('panel');
    await expect(record(page).getByText('Oct 24 – Nov 22', { exact: true })).toBeVisible();
    await expect(
      record(page).getByRole('heading', { name: '221 reviewed tickets', exact: true }),
    ).toBeVisible();

    // Opened with ?range=30, the page starts on 30 days.
    await page.goto('/app/dashboard?range=30');
    await expect(
      main(page).getByRole('group', { name: 'Range' }).getByRole('radio', { name: 'Last 30 days' }),
    ).toBeChecked();
  });

  test('the head: the sandbox line, Live, the population line with its explainer', async ({
    page,
  }) => {
    await openDashboard(page, sandbox(WEEK));
    await expect(
      main(page).getByText('Your sandbox · only your own tickets count here', { exact: false }),
    ).toBeVisible();
    await expect(main(page).getByRole('link', { name: 'Create or join a team' })).toHaveAttribute(
      'href',
      '/app/team',
    );
    await expect(main(page).getByText(/^Live · updated 9:30 AM$/)).toBeVisible();
    await main(page).getByRole('button', { name: 'What does the dashboard count?' }).click();
    await expect(
      page
        .getByRole('dialog', { name: 'Reviewed tickets' })
        .getByText(/A ticket counts once, in the hour it’s first confirmed, corrected or copied\./),
    ).toBeVisible();
  });
});
