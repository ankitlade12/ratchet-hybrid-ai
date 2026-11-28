import type { Locator, Page } from '@playwright/test';
import type { ScriptedCall } from '../../apps/web/src/app/scripted-model.ts';
import { expect, script, type TeamScript, teamDocs, teamScript, test } from './fixtures.ts';

// The dashboard in the test build (04-UI-SPEC §11; DASH-01, DASH-02, PRIV-03): seven days of a
// sandbox's hour documents, seeded in the scripted team store, read through the same listeners the
// app uses on Firestore. The page's clock is pinned to Sunday, Nov 22, 9:30 AM in Chicago, so every
// date it prints is fixed. Answers come from the labeled scripted adapter; no Gemini, no Firestore.

const NOW = Date.parse('2026-11-22T15:30:00Z');
const DAY = 86_400_000;
const LEAD_UID = 'leadUid'.padEnd(28, '0');
const LEAD = { uid: LEAD_UID, isAnonymous: true, displayName: null };

const KETTLE =
  'Kettle arrived cracked\nHi, my new kettle arrived cracked down the side. Order NW-20417.';
const KETTLE_ANSWER = JSON.stringify({
  category: 'damaged_item',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'NW-20417',
  product: 'kettle',
  customer_name: '',
  amount: '',
});
const TEAM_ID = 'TeamAutoId0000000001';
const MAYA_UID = 'mayaUid'.padEnd(28, '0');
const MAYA = { uid: MAYA_UID, isAnonymous: false, displayName: 'Maya Okafor' };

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

// A real team as plan 04-03 leaves it: Dana leads Northwind support and Maya, an agent, joined it;
// Maya's own sandbox stays hers.
function northwind(): NonNullable<TeamScript['docs']> {
  return {
    [`teams/${TEAM_ID}`]: {
      name: 'Northwind support',
      createdBy: LEAD_UID,
      createdAt: NOW - 5 * DAY,
      sandbox: false,
    },
    [`teams/${TEAM_ID}/members/${LEAD_UID}`]: {
      role: 'lead',
      joinedAt: NOW - 5 * DAY,
      name: 'Dana',
    },
    [`teams/${TEAM_ID}/members/${MAYA_UID}`]: {
      role: 'agent',
      joinedAt: NOW - 4 * DAY,
      name: 'Maya',
    },
    // The code Maya joined with, readable only by her and the lead (A-WR-01).
    [`teams/${TEAM_ID}/joins/${MAYA_UID}`]: { inviteCode: '7K3M9QXR2B5T8VWZ' },
    [`teams/${MAYA_UID}`]: {
      name: 'Sandbox',
      createdBy: MAYA_UID,
      createdAt: NOW - 9 * DAY,
      sandbox: true,
    },
    [`teams/${MAYA_UID}/members/${MAYA_UID}`]: {
      role: 'lead',
      joinedAt: NOW - 9 * DAY,
      name: 'You',
    },
    [`users/${MAYA_UID}`]: { teamId: TEAM_ID, updatedAt: NOW - 4 * DAY },
  };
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
    // The week's calls, costs and explicit urgency labels, kept in one hour for the test's sums.
    urgAgNanoV: 20,
    urgDisNanoV: 1,
    urgAgCloud: 9,
    urgDisCloud: 2,
    callTriage: 89,
    callShadow: 20,
    callCue: 6,
    callDraft: 60,
    baseTriage: 221,
    baseDraft: 150,
    costMicro: 41_234_500,
    baseCostMicro: 102_500_000,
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

// The week's drafts and times to category (hourDetail), in the same hour.
const WEEK_DETAILS: Record<string, Counts> = {
  '2026112116': {
    drShownDev: 40,
    drShownCloud: 110,
    drCopiedDev: 30,
    drCopiedCloud: 80,
    drLightDev: 24,
    drLightCloud: 66,
    drRegenCloud: 5,
    latDev2: 2,
    latDev3: 10,
    latDev4: 30,
    latDev5: 40,
    latDev6: 46,
    latDev7: 4,
    latCloud1: 30,
    latCloud2: 40,
    latCloud3: 10,
    latCloud4: 5,
    latCloud5: 2,
    latCloud6: 2,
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

// The cloud's category for that sample arrived in 2 to 3 s: the count record says the cloud answered
// it, so the time-to-category tile must have its time, never "observed 0 cloud answers".
const ONE_SAMPLE_DETAILS: Record<string, Counts> = {
  '2026112215': { latCloud2: 1 },
};

async function openDashboard(
  page: Page,
  docs: TeamScript['docs'],
  path = '/app/dashboard',
  failures?: TeamScript['failures'],
) {
  await page.clock.install({ time: NOW });
  await script(page, { availability: 'unavailable', calls: [] });
  await teamScript(page, { identity: LEAD, docs, ...(failures === undefined ? {} : { failures }) });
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

    test('the sandbox line: the link is its own line in the panel, and follows a " · " in a tab', async ({
      page,
    }) => {
      await openDashboard(page, sandbox(WEEK));
      const line = main(page).locator('.dashboard-team');
      const link = line.getByRole('link', { name: 'Create or join a team' });
      const lineBox = await line.boundingBox();
      const linkBox = await link.boundingBox();
      if (lineBox === null || linkBox === null) throw new Error('the sandbox line is not drawn');
      if (viewport.width < 900) {
        // The panel (04-UI-SPEC Amendment 5): no separator, and the link starts a line of its own
        // under the sentence.
        await expect(line.locator('.dashboard-sep')).toBeHidden();
        expect(linkBox.y).toBeGreaterThan(lineBox.y + 10);
        expect(Math.abs(linkBox.x - lineBox.x)).toBeLessThan(2);
      } else {
        // A tab: one line, the link after " · ", never run on from the sentence.
        await expect(line.locator('.dashboard-sep')).toBeVisible();
        await expect(line).toContainText(
          'only your own tickets count here · Create or join a team',
        );
        expect(lineBox.height).toBeLessThan(30);
        expect(linkBox.y).toBeLessThan(lineBox.y + 10);
      }
    });

    test('the head and the foot of the record share lines in a tab, and stack in the panel', async ({
      page,
    }) => {
      await openDashboard(page, sandbox(WEEK));
      const box = async (locator: Locator) => {
        const found = await locator.boundingBox();
        if (found === null) throw new Error('an element of the dashboard is not drawn');
        return found;
      };
      // 04-UI-SPEC Amendment 1. The live line and the range:
      const live = await box(main(page).getByText(/^Live · updated 9:30 AM$/));
      const range = await box(main(page).getByRole('group', { name: 'Range' }));
      // The team line and the population line:
      const team = await box(main(page).locator('.dashboard-team'));
      const population = await box(main(page).getByText(/^Counts cover tickets/));
      // And the record's "After review" line with the link to the privacy page:
      const after = await box(record(page).getByText('After review: 4 sent to the cloud later'));
      const privacy = await box(
        record(page).getByRole('link', { name: 'What Ratchet stores where' }),
      );
      if (viewport.width >= 900) {
        // Beside the range, on the h1's row, to its left.
        expect(Math.abs(live.y + live.height / 2 - (range.y + range.height / 2))).toBeLessThan(4);
        expect(live.x + live.width).toBeLessThanOrEqual(range.x);
        // One row for the two facts, the sandbox line first.
        expect(
          Math.abs(team.y + team.height / 2 - (population.y + population.height / 2)),
        ).toBeLessThan(8);
        expect(population.x).toBeGreaterThan(team.x + team.width);
        // The link ends the "After review" line.
        expect(Math.abs(privacy.y - after.y)).toBeLessThan(4);
        expect(privacy.x).toBeGreaterThan(after.x + after.width);
      } else {
        // Stacked: the live line under the range, the population line under the team line, and the
        // link under the "After review" sentence.
        expect(live.y).toBeGreaterThanOrEqual(range.y + range.height - 1);
        expect(population.y).toBeGreaterThanOrEqual(team.y + team.height - 1);
        expect(privacy.y).toBeGreaterThanOrEqual(after.y + after.height - 1);
      }
    });
  });
}

test.describe('the timeline (D4, §10.3)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the first viewport reaches every local-share step and today’s band, under the test band', async ({
    page,
  }) => {
    // 04-UI-SPEC Amendment 1: at 1280 × 800, with the 35px test band, the timeline's plot is
    // already in view: the finish review's first-viewport target.
    await openDashboard(page, sandbox(WEEK, WEEK_DETAILS));
    await expect(page.getByText(/^Test build: /)).toBeVisible();
    const steps = timeline(page).locator('.timeline-step.is-local');
    await expect(steps).toHaveCount(5);
    for (const step of await steps.all()) await expect(step).toBeInViewport({ ratio: 1 });
    await expect(timeline(page).locator('.timeline-band.is-local').last()).toBeInViewport({
      ratio: 1,
    });
  });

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
    await openDashboard(page, sandbox(ONE_SAMPLE, ONE_SAMPLE_DETAILS));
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
    // Time to category tells the same story as the record: Nano's zero names the 1 reviewed ticket
    // it is out of (04-UI-SPEC Amendment 3), and the cloud's one answer has its time.
    await expect(tiles(page).locator('.latency-row .stat-tile-line')).toHaveText([
      'observed 0 on-device answers in 1 reviewed ticket',
      '1 ticket, within 3 s',
    ]);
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

const rail = (page: Page) => main(page).locator('.dashboard-rail');
const forest = (page: Page) => main(page).locator('section.forest');
const tiles = (page: Page) => main(page).locator('.tiles');
const dayLog = (page: Page) => main(page).locator('section.day-log');

test.describe('by task, the tiles and by day (D5, D6, D7; DASH-01, DASH-02)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('by task: three fixed groups with each row’s agreement, n and local share', async ({
    page,
  }) => {
    await openDashboard(page, sandbox(WEEK, WEEK_DETAILS));
    const table = forest(page).getByRole('table');
    await expect(table.locator('thead tr').first().locator('th')).toHaveText([
      'Who answered',
      /^Agreement/,
      'Local share',
    ]);
    await expect(table.locator('th[scope="rowgroup"]')).toHaveText([
      'Triage Category and key fields. A copied ticket counts as matching.',
      'Urgency Only tickets where an agent confirmed or changed the urgency.',
      /^Drafts Copied drafts\. A draft matches when it was copied with light edits\./,
    ]);
    await expect(table.locator('tr.forest-row')).toHaveText([
      /^All answers96% \(213 of 221\)52% \(116 of 221\)$/,
      /^Nano on its own100% \(116 of 116\)$/,
      /^Nano, unverified75% \(12 of 16\)$/,
      /^Gemini in the cloud96% \(85 of 89\)$/,
      /^All answers91% \(29 of 32\)same as triage$/,
      /^Nano on its own95% \(20 of 21\)$/,
      /^Nano, unverifiedno confirmed or changed urgencies yet$/,
      /^Gemini in the cloud82% \(9 of 11\)$/,
      /^All copied drafts82% \(90 of 110\)27% drafted on device \(40 of 150\)$/,
      /^Drafted on device80% \(24 of 30\)$/,
      /^Drafted in the cloud83% \(66 of 80\)$/,
    ]);
    await expect(forest(page).getByText('5 drafts regenerated in the cloud')).toBeVisible();
    // A row with n = 0 draws no whisker; every other row draws one, hidden from screen readers.
    await expect(table.locator('tr.forest-row svg.agreement-whisker')).toHaveCount(10);
    await expect(table.locator('svg.agreement-whisker').first()).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    await expect(table.locator('tr.forest-row.is-summary polygon.agreement-marker')).toHaveCount(3);
  });

  test('the tiles: calls avoided, the spend at list price, and time to category by tier', async ({
    page,
  }) => {
    await openDashboard(page, sandbox(WEEK, WEEK_DETAILS));
    const avoided = tiles(page).getByRole('region', { name: 'Cloud calls avoided' });
    await expect(avoided.locator('.stat-tile-value')).toHaveText('196');
    await expect(avoided.getByText('about $61.27 saved, estimated at list price')).toBeVisible();
    const spend = tiles(page).getByRole('region', { name: 'Estimated cloud spend' });
    await expect(spend.locator('.stat-tile-value')).toHaveText('$41.23');
    await expect(
      spend.getByText('for 175 cloud calls at list price · $0.19 per reviewed ticket'),
    ).toBeVisible();
    const latency = tiles(page).getByRole('region', { name: 'Time to category' });
    await expect(latency.locator('.latency-tier')).toHaveText(['On device', 'In the cloud']);
    await expect(latency.locator('.latency-row .stat-tile-line')).toHaveText([
      'half within 6 s · 19 in 20 within 8 s (n=132)',
      'half within 3 s · 19 in 20 within 5 s (n=89)',
    ]);
    await expect(latency.locator('svg.latency-svg').first()).toHaveAttribute('aria-hidden', 'true');
    await latency.getByRole('button', { name: 'Show as table' }).click();
    const table = latency.getByRole('table', { name: 'Time to category by tier' });
    await expect(table.locator('tbody tr').nth(5)).toHaveText('5–6 s30% (40 of 132)2% (2 of 89)');
  });

  test('by day: newest first, today so far, the empty days folded into one line', async ({
    page,
  }) => {
    await openDashboard(page, sandbox(WEEK, WEEK_DETAILS));
    await expect(
      dayLog(page).getByText('Newest first. Days follow this computer’s time zone.'),
    ).toBeVisible();
    const table = dayLog(page).getByRole('table');
    await expect(table.locator('thead th')).toHaveText([
      'Day',
      'Reviewed',
      'On device',
      'Never left',
      'Agreement',
    ]);
    await expect(table.locator('tbody tr')).toHaveText([
      'Today, Nov 22so far41272798%',
      'Yesterday, Nov 2160363597%',
      'Fri, Nov 2050302896%',
      'Nov 18 – 19: no reviewed tickets',
      'Tue, Nov 1740242395%',
      'Mon, Nov 1630151597%',
    ]);
    // D7 sits in the rail, beside the open entry, above the team policy.
    await expect(rail(page).locator('section.day-log')).toHaveCount(1);
  });

  test('at 360 px the day log is list rows, the forest rows reflow to two lines', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await openDashboard(page, sandbox(WEEK, WEEK_DETAILS));
    await expect(dayLog(page).getByRole('table')).toHaveCount(0);
    const first = dayLog(page).locator('li.list-row').first();
    await expect(first).toContainText('Today, Nov 22');
    await expect(first.locator('.tag')).toHaveText('so far');
    await expect(first).toContainText('41 reviewed · 27 on device · 27 never left · agreement 98%');
    await expect(forest(page).locator('tr.forest-whisker-row')).toHaveCount(10);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('more calls than a cloud-only setup read “Extra cloud calls” with their own sentence', async ({
    page,
  }) => {
    await openDashboard(
      page,
      sandbox(
        {
          '2026112215': {
            reviewed: 2,
            byCloud: 2,
            triAgCloud: 2,
            callTriage: 2,
            callShadow: 2,
            callCue: 1,
            baseTriage: 2,
            costMicro: 4_464,
            baseCostMicro: 1_786,
          },
        },
        {
          // Both tickets were answered in the cloud, one within 2 s and one within 3 s.
          '2026112215': { latCloud1: 1, latCloud2: 1 },
        },
      ),
    );
    const extra = tiles(page).getByRole('region', { name: 'Extra cloud calls' });
    await expect(extra.locator('.stat-tile-value')).toHaveText('3');
    await expect(
      extra.getByText(
        'more than a cloud-only setup would have made, less than $0.01 more, estimated at list price. Double-checks and urgency checks add calls while Nano practices.',
      ),
    ).toBeVisible();
    await expect(tiles(page).getByRole('region', { name: 'Cloud calls avoided' })).toHaveCount(0);
    await expect(tiles(page).locator('.latency-row .stat-tile-line')).toHaveText([
      'observed 0 on-device answers in 2 reviewed tickets',
      '2 tickets, the slowest within 3 s',
    ]);
  });
});

test.describe('every state of the page (D9)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('empty: one card in place of the record, with both ways to get a count', async ({
    page,
  }) => {
    await openDashboard(page, sandbox({}));
    const empty = main(page).getByRole('region', {
      name: 'No reviewed tickets in the last 7 days',
    });
    await expect(
      empty.getByText('Counts appear after you confirm, correct or copy a ticket.'),
    ).toBeVisible();
    await expect(
      empty.getByText('This is your sandbox, so only your own tickets count here.'),
    ).toBeVisible();
    await expect(empty.getByRole('link', { name: 'Open the Workspace' })).toHaveAttribute(
      'href',
      '/app',
    );
    await expect(empty.getByRole('link', { name: 'Try a sample ticket' })).toHaveAttribute(
      'href',
      '/app?sample=charged-twice',
    );
    await expect(
      main(page).locator('section.timeline, section.forest, section.day-log'),
    ).toHaveCount(0);
    await expect(main(page).locator('#team-policy')).toBeVisible();
  });

  test('starting: “Starting your sandbox…” over still skeletons, then live', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await script(page, { availability: 'unavailable', calls: [] });
    await teamScript(page, { identity: 'none', signIn: { uid: LEAD_UID, delayMs: 1_500 } });
    await page.goto('/app/dashboard');
    await expect(main(page).getByText('Starting your sandbox…', { exact: true })).toBeVisible();
    for (const card of [
      'section.count-record',
      'section.timeline',
      'section.forest',
      'section.day-log',
    ]) {
      await expect(main(page).locator(`${card}[aria-busy="true"]`)).toBeVisible();
    }
    await expect(main(page).getByText(/^Live · updated /)).toBeVisible({ timeout: 10_000 });
  });

  test('E21: the sandbox can’t start, so its notice stands in for the record', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await script(page, { availability: 'unavailable', calls: [] });
    await teamScript(page, { identity: 'none', signIn: { code: 'auth/too-many-requests' } });
    await page.goto('/app/dashboard');
    await expect(page.locator('[data-notice="sandbox-failed"]')).toContainText(
      'Ratchet couldn’t start your sandbox, so team counts can’t load right now.',
    );
    await expect(main(page).getByText('Team counts can’t load yet', { exact: true })).toBeVisible();
    await expect(main(page).locator('.count-record, section.timeline')).toHaveCount(0);
    await expect(
      main(page).getByText('You can set a team policy once your sandbox starts.'),
    ).toBeVisible();
  });

  test('E13 holds the last render: “Paused · counts as of …” under the notice', async ({
    page,
  }) => {
    // A first visit leaves the sandbox cached on this device; the second can't reach the team's
    // data (every read refused as unavailable) but still knows its team, and its counts listen on.
    await openDashboard(page, sandbox(WEEK));
    await expect(record(page).getByRole('heading', { name: '221 reviewed tickets' })).toBeVisible();
    await page.addInitScript(() => {
      const given = (globalThis as { __RATCHET_TEAM_SCRIPT__?: object }).__RATCHET_TEAM_SCRIPT__;
      Object.assign(globalThis, {
        __RATCHET_TEAM_SCRIPT__: { ...given, failures: [{ op: 'get', code: 'unavailable' }] },
      });
    });
    await page.reload();
    await expect(page.locator('[data-notice="team-unreachable"]')).toContainText(
      'Ratchet couldn’t reach your team’s data.',
    );
    await expect(main(page).getByText(/^Paused · counts as of 9:3\d AM$/)).toBeVisible();
    await expect(record(page).getByRole('heading', { name: '221 reviewed tickets' })).toBeVisible();
    await expect(
      page.locator('[data-notice="team-unreachable"]').getByRole('button', { name: 'Try again' }),
    ).toBeVisible();
  });

  test('E14 holds the last render: a cloud 403 on the Workspace, then the Dashboard says Paused under the alert', async ({
    page,
  }) => {
    const refused: ScriptedCall[] = [
      { task: 'triage', tier: 'device', text: KETTLE_ANSWER, chunks: 2, delayMs: 50 },
      {
        task: 'triage',
        tier: 'cloud',
        text: '',
        error: {
          tier: 'cloud',
          name: 'FirebaseError',
          code: 'fetch-error',
          status: 403,
          message: '',
        },
      },
    ];
    await page.clock.install({ time: NOW });
    await script(page, { availability: 'available', calls: refused });
    await teamScript(page, { identity: LEAD, docs: sandbox(WEEK) });
    await page.goto('/app');
    await page.getByLabel('Ticket text').fill(KETTLE);
    await page.getByRole('button', { name: /^Triage ticket/ }).click();
    const strip = page.getByRole('banner');
    await expect(strip.getByRole('button', { name: 'Cloud blocked' })).toBeVisible();
    // The nav is in-app: the page, and what it knows about App Check, stay.
    await strip.getByRole('link', { name: 'Dashboard' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await expect(page.locator('[data-notice="app-check"]')).toHaveAttribute('role', 'alert');
    await expect(main(page).getByText(/^Paused · counts as of 9:3\d AM$/)).toBeVisible();
    await expect(record(page).getByRole('heading', { name: '221 reviewed tickets' })).toBeVisible();
  });

  test('offline: the counts hold as of their time, and the strip says Offline', async ({
    page,
    context,
  }) => {
    await openDashboard(page, sandbox(WEEK));
    await expect(main(page).getByText(/^Live · updated /)).toBeVisible();
    await context.setOffline(true);
    await expect(main(page).getByText(/^Offline · counts as of 9:3\d AM$/)).toBeVisible();
    await expect(
      page.locator('header.status-strip').getByText('Offline', { exact: true }),
    ).toBeVisible();
    await expect(record(page).getByRole('heading', { name: '221 reviewed tickets' })).toBeVisible();
    await context.setOffline(false);
  });

  test('an agent sees the same team totals, and the policy read-only (AF-11)', async ({ page }) => {
    const docs = northwind();
    for (const [key, counts] of Object.entries(WEEK)) {
      docs[`teams/${TEAM_ID}/hours/${key}`] = { v: 1, ...counts };
    }
    await page.clock.install({ time: NOW });
    await script(page, { availability: 'unavailable', calls: [] });
    await teamScript(page, { identity: MAYA, docs });
    await page.goto('/app/dashboard');
    await expect(
      main(page).getByText('Northwind support · 2 members · you’re an agent', { exact: true }),
    ).toBeVisible();
    await expect(record(page).getByRole('heading', { name: '221 reviewed tickets' })).toBeVisible();
    await expect(
      main(page).locator('#team-policy').getByText('Your team lead sets these.'),
    ).toBeVisible();
    await expect(main(page).locator('#team-policy select')).toHaveCount(0);
  });

  test('T12: the membership vanishes elsewhere, so the notice says so and the page counts the sandbox', async ({
    page,
    context,
  }) => {
    await page.clock.install({ time: NOW });
    await script(page, { availability: 'unavailable', calls: [] });
    await teamScript(page, { identity: MAYA, docs: northwind() });
    await page.goto('/app/dashboard');
    await expect(
      main(page).getByText('Northwind support · 2 members · you’re an agent', { exact: true }),
    ).toBeVisible();
    // The lead's removal lands in the shared store from another page of this context.
    const elsewhere = await context.newPage();
    await elsewhere.goto('/');
    await elsewhere.evaluate((path) => {
      const store = JSON.parse(localStorage.getItem('ratchet-test:team') ?? '{}');
      delete store.docs[path];
      localStorage.setItem('ratchet-test:team', JSON.stringify(store));
    }, `teams/${TEAM_ID}/members/${MAYA_UID}`);
    const notice = page.locator('[data-notice="membership-lost"]');
    await expect(notice).toContainText(
      'You’re no longer in Northwind support. Ratchet counts your tickets in your own sandbox.',
    );
    await expect(
      main(page).getByText('Your sandbox · only your own tickets count here', { exact: false }),
    ).toBeVisible();
    await notice.getByRole('button', { name: 'Dismiss notice' }).click();
    await expect(notice).toHaveCount(0);
    await elsewhere.close();
  });

  test('E19 and E20: counts stuck on this device, and dropped counts said once', async ({
    page,
  }) => {
    const docs = sandbox(WEEK);
    // Every write of an hour document is refused as unavailable from the first load, so no pass of
    // the flusher, early or late, can send the row below.
    await openDashboard(page, docs, '/app/dashboard', [
      { op: 'commit', path: `teams/${LEAD_UID}/hours`, code: 'unavailable' },
    ]);
    // The app's own database exists once the page is live; opening it sooner would create it empty.
    await expect(main(page).getByText(/^Live · updated /)).toBeVisible();
    // This device's outbox holds a row from three hours ago that can't reach the team, and the
    // metrics dropped two rows too old to send.
    const threeHoursAgo = new Date(NOW - 3 * 3_600_000);
    const key = threeHoursAgo.toISOString().replace(/[-:T]/g, '').slice(0, 10);
    await page.evaluate(
      ({ teamId, hourKey }) =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('ratchet');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            try {
              const tx = db.transaction(['outbox', 'meta'], 'readwrite');
              tx.objectStore('outbox').put({
                teamId,
                hourKey,
                hours: { reviewed: 1 },
                hourDetail: {},
              });
              tx.objectStore('meta').put({ key: 'metrics:dropped', value: 2 });
              tx.oncomplete = () => {
                db.close();
                resolve();
              };
              tx.onerror = () => reject(tx.error);
            } catch (error) {
              db.close();
              reject(error);
            }
          };
        }),
      { teamId: LEAD_UID, hourKey: key },
    );
    await page.reload();
    await expect(
      main(page).getByText(
        /^This device’s counts haven’t reached your team since 6:00 AM\. Ratchet keeps trying, and the Workspace isn’t affected\.$/,
      ),
    ).toBeVisible();
    const dropped = page.locator('[data-notice="counts-dropped"]');
    await expect(dropped).toContainText(
      'Some counts from more than 29 days ago couldn’t be sent and were dropped. Newer counts are unaffected.',
    );
    await dropped.getByRole('button', { name: 'Dismiss notice' }).click();
    await expect(dropped).toHaveCount(0);
    // Once: the next visit doesn't say it again.
    await page.reload();
    await expect(main(page).getByText(/^Live · updated |^Paused/)).toBeVisible();
    await expect(page.locator('[data-notice="counts-dropped"]')).toHaveCount(0);
    expect(Object.keys(await teamDocs(page)).some((path) => path.includes('/hours/'))).toBe(true);
  });
});
