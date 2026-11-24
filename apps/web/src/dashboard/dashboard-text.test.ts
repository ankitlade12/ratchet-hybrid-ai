import { describe, expect, test } from 'vitest';
import {
  afterReviewLine,
  agreementCell,
  armLine,
  BUCKET_LABELS,
  bucketTip,
  COUNTS_DROPPED,
  callsTile,
  countCell,
  dashboardAnnouncement,
  dayAgreementCell,
  dayFacts,
  draftsLocalShare,
  emptyTitle,
  finalizationLine,
  forestGroups,
  fraction,
  hourTooltip,
  KILL_SWITCH_NOTICE,
  latencyLine,
  lightEditsHelp,
  likelyRange,
  noAnswerLine,
  noReviewedTickets,
  noReviewedTicketsYet,
  observedZero,
  pct,
  pendingLine,
  rateText,
  regeneratedLine,
  reviewedTitle,
  spendTile,
  statusLine,
  teamLine,
  timelineSummary,
  triageLocalShare,
  URGENCY_LOCAL_SHARE,
  usd,
  whiskerTip,
} from './dashboard-text.ts';

// The dashboard's words and numbers (04-UI-SPEC §11, §18.4, §18.5): every percentage with its n,
// fractions below 10, "observed 0 in {n}" for a zero, dollars from integer micro-USD at display only.

describe('numbers (§18.4)', () => {
  test('a percent is whole and rounded half up in integers', () => {
    expect(pct(1, 8)).toBe('13%');
    expect(pct(1, 40)).toBe('3%');
    expect(pct(395, 412)).toBe('96%');
    expect(pct(11, 18)).toBe('61%');
    expect(pct(17, 18)).toBe('94%');
    expect(pct(31, 58)).toBe('53%');
  });

  test('never “100%” unless every one agreed', () => {
    expect(pct(412, 412)).toBe('100%');
    expect(pct(999, 1000)).toBe('99%');
    expect(pct(1999, 2000)).toBe('99%');
  });

  test('“less than 1%” for a share under half a percent, and 1% from half a percent', () => {
    expect(pct(1, 201)).toBe('less than 1%');
    expect(pct(1, 200)).toBe('1%');
  });

  test('a zero is never a bare 0%: it reads “observed 0 in {n}”', () => {
    expect(pct(0, 412)).toBe('observed 0 in 412');
    expect(observedZero(4)).toBe('observed 0 in 4');
    // The zero form wins over the small-n form: the judge's one ticket reads "observed 0 in 1".
    expect(rateText(0, 4)).toBe('observed 0 in 4');
    expect(rateText(0, 1)).toBe('observed 0 in 1');
    expect(rateText(0, 18)).toBe('observed 0 in 18');
  });

  test('below 10 a share is a fraction with no percent; from 10 the percent carries its n', () => {
    expect(fraction(3, 5)).toBe('3 of 5');
    expect(rateText(3, 5)).toBe('3 of 5');
    expect(rateText(9, 9)).toBe('9 of 9');
    expect(rateText(11, 18)).toBe('61% (11 of 18)');
    expect(rateText(1204, 1300)).toBe('93% (1,204 of 1,300)');
    expect(rateText(0, 0)).toBe('');
  });

  test('likely ranges: ends strictly between 0 and 1 never read 0 or 100', () => {
    expect(likelyRange(0.93488, 0.97412)).toBe('likely 93–97%');
    expect(likelyRange(0, 0.0034)).toBe('likely 0–1%');
    expect(likelyRange(0.9978, 1)).toBe('likely 99–100%');
  });

  test('dollars from integer micro-USD, rounded to cents only at display', () => {
    expect(usd(0)).toBe('$0');
    expect(usd(4_000)).toBe('less than $0.01');
    expect(usd(4_999)).toBe('less than $0.01');
    expect(usd(5_000)).toBe('$0.01');
    expect(usd(310_000)).toBe('$0.31');
    expect(usd(12_400_000)).toBe('$12.40');
    expect(usd(1_204_504_999)).toBe('$1,204.50');
  });
});

describe('the page head (D1)', () => {
  test('a real team names itself, its members and the reader’s role; the sandbox says whose tickets count', () => {
    const team = { name: 'Northwind support', sandbox: false, role: 'lead' as const };
    expect(teamLine(team, 8)).toBe('Northwind support · 8 members · you’re the lead');
    expect(teamLine({ ...team, role: 'agent' }, 1)).toBe(
      'Northwind support · 1 member · you’re an agent',
    );
    expect(teamLine(team, null)).toBe('Northwind support · you’re the lead');
    expect(teamLine({ name: 'Sandbox', sandbox: true, role: 'lead' }, 1)).toBe(
      'Your sandbox · only your own tickets count here',
    );
  });

  test('the status line in each state', () => {
    const now = Date.parse('2026-11-22T15:00:00Z');
    const at = Date.parse('2026-11-22T14:42:00Z');
    expect(statusLine({ kind: 'starting' }, now)).toBe('Starting your sandbox…');
    expect(statusLine({ kind: 'loading' }, now)).toBe('Loading your team’s counts…');
    expect(statusLine({ kind: 'live', at }, now)).toMatch(/^Live · updated \d{1,2}:42 [AP]M$/);
    expect(statusLine({ kind: 'offline', at }, now)).toMatch(/^Offline · counts as of /);
    expect(statusLine({ kind: 'offline', at: null }, now)).toBe(
      'Team counts load when you reconnect.',
    );
    expect(statusLine({ kind: 'paused', at }, now)).toMatch(/^Paused · counts as of /);
    expect(statusLine({ kind: 'no-session' }, now)).toBe('Team counts can’t load yet');
  });

  test('the pending line: waiting counts, later updates, and stuck counts (E19)', () => {
    const now = Date.parse('2026-11-22T15:00:00Z');
    const none = { reviewed: 0, onlyLaterUpdates: false, oldestAt: null, dropped: 0 };
    expect(pendingLine(none, true, now)).toBeNull();
    const one = { ...none, reviewed: 1, oldestAt: Date.parse('2026-11-22T14:00:00Z') };
    expect(pendingLine(one, true, now)).toEqual({
      text: 'This device has counts for 1 reviewed ticket waiting to send. They send within a minute.',
      stuck: false,
    });
    expect(pendingLine({ ...one, reviewed: 3 }, false, now)?.text).toBe(
      'This device has counts for 3 reviewed tickets waiting to send. They send when you reconnect.',
    );
    expect(
      pendingLine({ ...none, onlyLaterUpdates: true, oldestAt: one.oldestAt }, true, now),
    ).toEqual({ text: 'This device has later updates waiting to send.', stuck: false });
    const stuck = pendingLine({ ...one, oldestAt: Date.parse('2026-11-22T12:00:00Z') }, true, now);
    expect(stuck?.stuck).toBe(true);
    expect(stuck?.text).toMatch(
      /^This device’s counts haven’t reached your team since .+\. Ratchet keeps trying, and the Workspace isn’t affected\.$/,
    );
    // Offline, waiting is expected: never E19.
    expect(
      pendingLine({ ...one, oldestAt: Date.parse('2026-11-22T12:00:00Z') }, false, now)?.stuck,
    ).toBe(false);
  });
});

describe('the count record (D3, PRIV-03)', () => {
  test('the title and the finalization line, singular and plural (§18.5)', () => {
    expect(reviewedTitle(1)).toBe('1 reviewed ticket');
    expect(reviewedTitle(412)).toBe('412 reviewed tickets');
    expect(finalizationLine({ confirmed: 0, corrected: 0, copied: 1 })).toBe(
      '0 confirmed · 0 corrected · 1 copied',
    );
  });

  test('an arm reads its count, label and percent; below 10 a fraction with no percent', () => {
    expect(armLine(236, 412, 'answered on device')).toEqual({
      kind: 'count',
      count: '236',
      label: 'answered on device',
      share: '57%',
    });
    expect(armLine(3, 5, 'never left the device')).toEqual({
      kind: 'count',
      count: '3 of 5',
      label: 'never left the device',
      share: null,
    });
  });

  test('a zero arm reads “{Label}: observed 0 in {reviewed}”, the cloud arm included', () => {
    expect(armLine(0, 1, 'answered on device')).toEqual({
      kind: 'zero',
      text: 'Answered on device: observed 0 in 1',
    });
    expect(armLine(0, 412, 'sent to the cloud')).toEqual({
      kind: 'zero',
      text: 'Sent to the cloud: observed 0 in 412',
    });
  });

  test('reviewed without an answer only when nonzero; after review with zero parts left out', () => {
    expect(noAnswerLine(0)).toBeNull();
    expect(noAnswerLine(2)).toBe('2 reviewed without an answer');
    expect(afterReviewLine({ differed: 0, urgRaised: 0, sent: 0 })).toBeNull();
    expect(afterReviewLine({ differed: 1, urgRaised: 2, sent: 3 })).toBe(
      'After review: 1 cloud check came back different · 2 urgencies raised · 3 sent to the cloud later',
    );
    expect(afterReviewLine({ differed: 3, urgRaised: 1, sent: 0 })).toBe(
      'After review: 3 cloud checks came back different · 1 urgency raised',
    );
  });
});

describe('the timeline (D4, §10.3)', () => {
  test('two or more days: from the first day’s local share to the last’s, then agreement over all', () => {
    expect(
      timelineSummary(
        [
          { day: 'Nov 16', localShare: { a: 12, n: 30 }, agreement: { a: 29, n: 30 } },
          { day: 'Nov 22', localShare: { a: 25, n: 41 }, agreement: { a: 40, n: 41 } },
        ],
        { a: 395, n: 412 },
      ),
    ).toBe(
      'Local share went from 40% on Nov 16 (12 of 30) to 61% on Nov 22 (25 of 41). Agreement was 96% (395 of 412) over all reviewed tickets.',
    );
  });

  test('a day under 10 reads its fraction alone, and a zero reads observed 0', () => {
    expect(
      timelineSummary(
        [
          { day: 'Nov 21', localShare: { a: 3, n: 5 }, agreement: { a: 5, n: 5 } },
          { day: 'Nov 22', localShare: { a: 0, n: 12 }, agreement: { a: 12, n: 12 } },
        ],
        { a: 17, n: 17 },
      ),
    ).toBe(
      'Local share went from 3 of 5 on Nov 21 to observed 0 in 12 on Nov 22. Agreement was 100% (17 of 17) over all reviewed tickets.',
    );
  });

  test('one day: that day’s two rates', () => {
    expect(
      timelineSummary([{ day: 'Nov 22', localShare: { a: 0, n: 1 }, agreement: { a: 1, n: 1 } }], {
        a: 1,
        n: 1,
      }),
    ).toBe('On Nov 22, local share was observed 0 in 1 and agreement 1 of 1.');
  });

  test('the tooltip: percent with n from 10, fractions below, observed 0 for a zero', () => {
    expect(
      hourTooltip(
        'Sat, Nov 21 · 2–3 PM',
        { localShare: { a: 11, n: 18 }, agreement: { a: 17, n: 18 } },
        { localShare: { a: 31, n: 58 }, agreement: { a: 56, n: 58 } },
      ),
    ).toEqual({
      head: 'Sat, Nov 21 · 2–3 PM',
      local: '61% local share (11 of 18)',
      agreement: '94% agreement (17 of 18)',
      day: 'That day: 53% local share (31 of 58) · 97% agreement (56 of 58)',
    });
    expect(
      hourTooltip(
        'Sat, Nov 21 · 3–4 PM',
        { localShare: { a: 0, n: 4 }, agreement: { a: 4, n: 4 } },
        { localShare: { a: 5, n: 8 }, agreement: { a: 8, n: 8 } },
      ),
    ).toEqual({
      head: 'Sat, Nov 21 · 3–4 PM',
      local: 'local share: observed 0 in 4',
      agreement: 'agreement 4 of 4',
      day: 'That day: local share 5 of 8 · agreement 8 of 8',
    });
  });
});

describe('the empty dashboard and the announcement (D9, §16)', () => {
  test('the range in the empty heading, and the polite summary', () => {
    expect(emptyTitle(7)).toBe('No reviewed tickets in the last 7 days');
    expect(emptyTitle(30)).toBe('No reviewed tickets in the last 30 days');
    expect(dashboardAnnouncement(412, 7, 236, 198)).toBe(
      'Dashboard: 412 reviewed tickets in the last 7 days. 236 answered on device; 198 never left the device.',
    );
  });
});

describe('by task (D5, DASH-01)', () => {
  test('n = 0 reads each group’s own wording, with no whisker to draw', () => {
    expect(agreementCell('triage', 0, 0)).toBe('no tickets yet');
    expect(agreementCell('urgency', 0, 0)).toBe('no confirmed or changed urgencies yet');
    expect(agreementCell('drafts', 0, 0)).toBe('no copied drafts yet');
  });

  test('agreement with its n; a fraction below 10; observed 0 for a zero', () => {
    expect(agreementCell('triage', 197, 201)).toBe('98% (197 of 201)');
    expect(agreementCell('urgency', 3, 4)).toBe('3 of 4');
    expect(agreementCell('drafts', 0, 12)).toBe('observed 0 in 12');
  });

  test('the summary rows’ local share, and a cell with nothing to count', () => {
    expect(triageLocalShare(116, 221)).toBe('52% (116 of 221)');
    expect(triageLocalShare(0, 1)).toBe('observed 0 in 1');
    expect(URGENCY_LOCAL_SHARE).toBe('same as triage');
    expect(draftsLocalShare(6, 12)).toBe('50% drafted on device (6 of 12)');
    expect(draftsLocalShare(2, 5)).toBe('2 of 5 drafted on device');
    expect(draftsLocalShare(0, 12)).toBe('drafted on device: observed 0 in 12');
    expect(draftsLocalShare(0, 0)).toBe('not answered on this device yet');
  });

  test('regenerated drafts, only when there are any', () => {
    expect(regeneratedLine(0)).toBeNull();
    expect(regeneratedLine(1)).toBe('1 draft regenerated in the cloud');
    expect(regeneratedLine(4)).toBe('4 drafts regenerated in the cloud');
  });

  test('the whisker’s tooltip: the likely range from 10, the fraction alone below', () => {
    expect(whiskerTip(395, 412)).toBe('96% agreement · likely 93–97% (395 of 412)');
    expect(whiskerTip(3, 4)).toBe('agreement 3 of 4');
    expect(whiskerTip(0, 12)).toBe('agreement: observed 0 in 12 · likely 0–24%');
  });

  test('the light-edits explainer names the ratio in force', () => {
    expect(lightEditsHelp(0.3)).toMatchObject({
      question: 'What are light edits?',
      title: 'Light edits.',
      body: 'The agent changed 30% of the draft’s words or fewer before copying it.',
    });
  });
});

describe('the forest’s three fixed groups (D5, UIC E4)', () => {
  test('always three groups, summary rows first, the regenerated line under Drafts', async () => {
    const { aggregateTotals, sumCounters } = await import('@ratchet/router');
    const groups = forestGroups(
      aggregateTotals(
        sumCounters([
          {
            reviewed: 3,
            byNanoV: 1,
            byCloud: 2,
            triAgNanoV: 1,
            triAgCloud: 2,
            drShownCloud: 2,
            drCopiedCloud: 1,
            drLightCloud: 1,
            drRegenCloud: 1,
          },
        ]),
      ),
    );
    expect(groups.map((group) => [group.name, group.rows.map((row) => row.label)])).toEqual([
      ['Triage', ['All answers', 'Nano on its own', 'Nano, unverified', 'Gemini in the cloud']],
      ['Urgency', ['All answers', 'Nano on its own', 'Nano, unverified', 'Gemini in the cloud']],
      ['Drafts', ['All copied drafts', 'Drafted on device', 'Drafted in the cloud']],
    ]);
    const [triage, urgency, drafts] = groups;
    expect(triage?.rows.map((row) => row.agreement)).toEqual([
      '3 of 3',
      '1 of 1',
      'no tickets yet',
      '2 of 2',
    ]);
    expect(triage?.rows[0]?.localShare).toBe('1 of 3');
    expect(urgency?.rows[0]).toMatchObject({
      agreement: 'no confirmed or changed urgencies yet',
      localShare: 'same as triage',
    });
    expect(drafts?.rows[0]?.localShare).toBe('drafted on device: observed 0 in 2');
    expect(drafts?.rows[1]?.agreement).toBe('no copied drafts yet');
    expect(drafts?.after).toBe('1 draft regenerated in the cloud');
  });
});

describe('the tiles (D6, DASH-02)', () => {
  test('calls avoided with its estimated savings, at list price', () => {
    expect(callsTile(22, 222_720)).toEqual({
      title: 'Cloud calls avoided',
      value: '22',
      line: 'about $0.22 saved, estimated at list price',
    });
    expect(callsTile(1, 893).line).toBe('less than $0.01 saved, estimated at list price');
  });

  test('negative: “Extra cloud calls” with its own sentence, never a bare minus sign', () => {
    const extra = callsTile(-3, -26_780);
    expect(extra).toEqual({
      title: 'Extra cloud calls',
      value: '3',
      // Every dollar figure says it is an estimate at list price (the plan's DASH-02 truth), the
      // negative tile's included.
      line: 'more than a cloud-only setup would have made, about $0.03 more, estimated at list price. Double-checks and urgency checks add calls while Nano practices.',
    });
    expect(extra.value).not.toMatch(/-|−/);
  });

  test('zero: “0” and the same number of calls as a cloud-only setup', () => {
    expect(callsTile(0, 0)).toEqual({
      title: 'Cloud calls avoided',
      value: '0',
      line: 'the same number of cloud calls as a cloud-only setup',
    });
  });

  test('spend: the estimate, its calls and its cost per reviewed ticket; none reads $0 and observed 0', () => {
    expect(spendTile(124_000_000, 236, 412)).toEqual({
      title: 'Estimated cloud spend',
      value: '$124.00',
      line: 'for 236 cloud calls at list price · $0.30 per reviewed ticket',
    });
    // A judge's one copied sample, triaged and drafted in the cloud.
    expect(spendTile(2_483, 2, 1)).toEqual({
      title: 'Estimated cloud spend',
      value: 'less than $0.01',
      line: 'for 2 cloud calls at list price · less than $0.01 per reviewed ticket',
    });
    expect(spendTile(1_787, 1, 3).line).toBe(
      'for 1 cloud call at list price · less than $0.01 per reviewed ticket',
    );
    expect(spendTile(0, 0, 1)).toEqual({
      title: 'Estimated cloud spend',
      value: '$0',
      line: 'observed 0 cloud calls in 1 reviewed ticket',
    });
  });

  test('time to category at the buckets’ resolution: half within, 19 in 20 within', () => {
    expect(latencyLine([0, 0, 4, 20, 60, 48, 100, 4, 0], 'device', 236)).toBe(
      'half within 6 s · 19 in 20 within 8 s (n=236)',
    );
    expect(latencyLine([0, 0, 0, 0, 0, 10, 8, 0, 2], 'device', 20)).toBe(
      'half within 6 s · more than 1 in 20 took over 12 s (n=20)',
    );
  });

  test('below 10 answers, the count and the slowest bucket; none reads observed 0 by tier', () => {
    expect(latencyLine([0, 2, 3, 0, 0, 0, 0, 0, 0], 'cloud', 9)).toBe(
      '5 tickets, the slowest within 3 s',
    );
    expect(latencyLine([0, 0, 0, 0, 0, 0, 0, 0, 3], 'device', 9)).toBe(
      '3 tickets, the slowest over 12 s',
    );
    // The n of the zero form is the range's reviewed tickets, and it carries its noun.
    expect(latencyLine([0, 0, 0, 0, 0, 0, 0, 0, 0], 'device', 12)).toBe(
      'observed 0 on-device answers in 12 reviewed tickets',
    );
    expect(latencyLine([0, 0, 0, 0, 0, 0, 0, 0, 0], 'cloud', 12)).toBe(
      'observed 0 cloud answers in 12 reviewed tickets',
    );
    expect(latencyLine([0, 0, 0, 0, 0, 0, 0, 0, 0], 'device', 1)).toBe(
      'observed 0 on-device answers in 1 reviewed ticket',
    );
    expect(latencyLine([0, 0, 0, 0, 0, 0, 0, 0, 0], 'cloud', 1204)).toBe(
      'observed 0 cloud answers in 1,204 reviewed tickets',
    );
  });

  test('the histogram’s buckets and tooltip', () => {
    expect(BUCKET_LABELS).toEqual([
      'under 1 s',
      '1–2 s',
      '2–3 s',
      '3–4 s',
      '4–5 s',
      '5–6 s',
      '6–8 s',
      '8–12 s',
      '12 s or more',
    ]);
    expect(bucketTip(5, 48, 236)).toBe('5–6 s: 48 of 236 (20%)');
    expect(bucketTip(5, 2, 4)).toBe('5–6 s: 2 of 4');
    expect(bucketTip(0, 0, 236)).toBe('under 1 s: observed 0 in 236');
  });
});

describe('by day (D7)', () => {
  test('cells: counts beside the n in Reviewed; fractions below 10; observed 0 for a zero', () => {
    expect(countCell(132, 221)).toBe('132');
    expect(countCell(3, 5)).toBe('3 of 5');
    expect(countCell(0, 41)).toBe('observed 0');
    expect(dayAgreementCell(213, 221)).toBe('96%');
    expect(dayAgreementCell(4, 5)).toBe('4 of 5');
    expect(dayAgreementCell(0, 12)).toBe('observed 0');
  });

  test('a narrow row’s facts, with §18.5’s plurals', () => {
    expect(dayFacts({ reviewed: 41, onDevice: 26, neverLeft: 27, agreement: 40 })).toBe(
      '41 reviewed · 26 on device · 27 never left · agreement 98%',
    );
    expect(dayFacts({ reviewed: 5, onDevice: 0, neverLeft: 3, agreement: 5 })).toBe(
      '5 reviewed · observed 0 on device · 3 of 5 never left · agreement 5 of 5',
    );
  });

  test('empty days', () => {
    expect(noReviewedTickets('Nov 18 – 19')).toBe('Nov 18 – 19: no reviewed tickets');
    expect(noReviewedTickets('Wed, Nov 18')).toBe('Wed, Nov 18: no reviewed tickets');
    expect(noReviewedTicketsYet('Today, Nov 22')).toBe('Today, Nov 22: no reviewed tickets yet');
  });
});

describe('the dashboard’s own notices (D2, §15)', () => {
  test('the kill switch: paused for everyone, what still happens, and why local share reads 0', () => {
    expect(KILL_SWITCH_NOTICE).toEqual({
      first: 'On-device answers are paused by Ratchet for everyone.',
      rest: 'The cloud answers every ticket and Nano keeps practicing, so local share stays at 0 until they’re back.',
    });
  });

  test('E20: dropped counts', () => {
    expect(COUNTS_DROPPED).toEqual({
      first: 'Some counts from more than 29 days ago couldn’t be sent and were dropped.',
      rest: 'Newer counts are unaffected.',
    });
  });
});
