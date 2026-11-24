// Fixture mode (UI-SPEC §2, [UIR] 43): the landing renders the Workspace's real components from
// static views, so with interactive false (and no runtime) they draw the same marks with no
// focusable control, render example text as text only, and pull no Firebase or router runtime
// into the page. The render check uses preact-render-to-string, which npm installs and locks as
// preact-iso's peer; the import check walks the source of every fixture-capable module, read raw
// through Vite's glob import.
import { bankEntryFor } from '@ratchet/router';
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import type { ShellView } from '../app/shell-state.ts';
import { Lockup } from '../brand/lockup.tsx';
import { MARK_GLYPHS, MARK_VARIANT } from '../brand/mark.ts';
import { DockedPanel } from '../landing/docked-panel.tsx';
import { LANDING_FIXTURES } from '../landing/fixtures.ts';
import { RecordEntries } from '../landing/record-entries.tsx';
import { DraftCard } from './draft-card.tsx';
import { recordPolicy } from './explain-text.ts';
import { Explainer } from './explainer.tsx';
import { NoticeStack } from './notice-stack.tsx';
import { shellNotices } from './notices.ts';
import { PracticeMeter } from './practice-meter.tsx';
import { Receipt } from './receipt.tsx';
import { RecordCard } from './record-card.tsx';
import { StatusStrip } from './status-strip.tsx';
import { stripItems } from './strip-items.ts';
import { TermHelp } from './term-help.tsx';
import {
  answerStates,
  cloudAnswered,
  deviceVerified,
  doubleChecked,
  NANO,
  PRACTICING,
} from './test-views.ts';
import { TicketView } from './ticket-view.tsx';
import { trustNumbers } from './trust-numbers.ts';
import { TrustWhisker } from './trust-whisker.tsx';
import type { WorkspaceView } from './view-model.ts';

// Anything a keyboard or a pointer could land on.
const FOCUSABLE = /<(button|input|textarea|select|a)\b|tabindex=|popover|contenteditable/i;

function receipt(view: WorkspaceView, explainerOpen = false) {
  return h(Receipt, {
    view,
    runtime: null,
    explainerOpen,
    onToggleExplainer: () => {},
    interactive: false,
  });
}

// The front door's docked example panel draws the strip from a fixture view (UI-SPEC §2, §24).
const BUSY_SHELL: ShellView = {
  online: false,
  pending: { queued: 2, retryWaiting: 0 },
  backOnline: null,
  onDevice: { availability: 'available', paused: false },
  cloud: { appCheckBlocked: true, busy: true, paused: true },
  storage: 'blocking',
  updateReady: true,
  appCheckStuck: false,
};

describe('fixture renders hold no focusable control', () => {
  test('the receipt in every answer-label state, with the explainer open too', () => {
    for (const [name, { view }] of Object.entries(answerStates())) {
      for (const open of [false, true]) {
        const html = renderToString(receipt(view, open));
        expect(html, name).toContain('class="receipt"');
        expect(html, name).not.toMatch(FOCUSABLE);
      }
    }
  });

  test('a double-check line and a trust line draw their "?" as a plain mark', () => {
    const html = renderToString(receipt(doubleChecked()));
    expect(html).toContain('term-help is-static');
    expect(html).not.toMatch(FOCUSABLE);
  });

  test('the practice meter, from the snapshot it is given', () => {
    const html = renderToString(
      h(PracticeMeter, {
        view: cloudAnswered(),
        runtime: null,
        snapshot: PRACTICING,
        interactive: false,
      }),
    );
    expect(html).toContain(
      'matched 13 of 13 · trust 84% of the 90% needed · about 8 more matches to go',
    );
    expect(html).not.toMatch(FOCUSABLE);
  });

  test('the whisker is hidden from assistive technology and never focusable', () => {
    for (const size of ['receipt', 'meter', 'settings'] as const) {
      const html = renderToString(
        h(TrustWhisker, { numbers: trustNumbers(PRACTICING, 0.9, 200), tau: 0.9, size }),
      );
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain('focusable="false"');
      expect(html).not.toMatch(FOCUSABLE);
    }
  });

  test('term help', () => {
    const html = renderToString(h(TermHelp, { term: 'Trust', interactive: false }));
    expect(html).toBe('<span class="term-help is-static" aria-hidden="true">?</span>');
  });

  test('the draft card, streaming and done, draws its text as text only (plan 03-12)', () => {
    const streaming = deviceVerified(undefined, [
      { type: 'draft.started', tier: 'device', reason: 'auto', promptHash: 'h-draft' },
      { type: 'draft.delta', text: 'Hi <b>there</b>,' },
    ]);
    const done = deviceVerified(undefined, [
      { type: 'draft.started', tier: 'device', reason: 'auto', promptHash: 'h-draft' },
      { type: 'draft.done', tier: 'device', text: 'Hi <b>there</b>,', latencyMs: 9000 },
    ]);
    for (const view of [streaming, done]) {
      const html = renderToString(h(DraftCard, { view, runtime: null, interactive: false }));
      expect(html).toContain('Draft reply');
      expect(html).toContain('Hi &lt;b>there&lt;/b>,');
      expect(html).not.toMatch(FOCUSABLE);
    }
    expect(
      renderToString(h(DraftCard, { view: done, runtime: null, interactive: false })),
    ).toContain('Drafted by Nano on this device');
  });

  test('the record card that hosts the receipt', () => {
    for (const { view } of Object.values(answerStates())) {
      const html = renderToString(h(RecordCard, { view, runtime: null, interactive: false }));
      expect(html).not.toMatch(FOCUSABLE);
    }
  });

  test('the status strip, with its lockup and every kind of item', () => {
    for (const surface of ['panel', 'tab'] as const) {
      const items = stripItems(BUSY_SHELL, surface);
      const html = renderToString(h(StatusStrip, { items, surface, interactive: false }));
      expect(html).not.toMatch(FOCUSABLE);
      expect(html).toContain('class="lockup"');
      // The lockup draws the mark Ratchet ships: the user's "R" monogram (D-29a).
      expect(html).toContain(`d="${MARK_GLYPHS[MARK_VARIANT].d}"`);
      for (const item of items) expect(html).toContain(item.text);
      // Row 1 ends the way the live panel's does: a static "Menu" (04-UI-SPEC §25 A8).
      expect(html).toContain('<span class="text-button strip-menu strip-page is-static">Menu<svg');
    }
  });

  test('the lockup is plain without a link, and its mark is hidden from assistive technology', () => {
    const html = renderToString(h(Lockup, { href: undefined }));
    expect(html).not.toMatch(FOCUSABLE);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('>Ratchet</span>');
  });

  test('the ticket view draws the panel’s ticket with no toggle and no New ticket', () => {
    const view = LANDING_FIXTURES.views.panel;
    const html = renderToString(
      h(TicketView, { view, now: view.createdAt, purged: false, interactive: false }),
    );
    expect(html).toContain('class="card ticket-view is-static"');
    expect(html).toContain('Marlow Canvas Duffel arrived torn (order NWO-58210)');
    expect(html).not.toContain('New ticket');
    expect(html).not.toMatch(FOCUSABLE);
  });

  test('the front door’s docked example panel', () => {
    const html = renderToString(h(DockedPanel, {}));
    expect(html).toContain('aria-label="Example of the Ratchet side panel"');
    expect(html).toContain('class="docked-panel-frame" aria-hidden="true"');
    expect(html).toContain('Illustrative example. No model runs on this page.');
    expect(html).toContain('trusted 96% (n=180)');
    // Its hidden summary names the draft too (amendment A13).
    expect(html).toContain(
      'Trusted 96 percent from 180 tickets. Its reply was drafted by Nano on this device.</p>',
    );
    expect(html).not.toMatch(FOCUSABLE);
  });

  test('the docked panel ends with the top of Nano’s draft, after the record card (§24.1)', () => {
    const html = renderToString(h(DockedPanel, {}));
    const record = html.indexOf('class="card record-card');
    const draft = html.indexOf('class="docked-panel-draft"');
    expect(record).toBeGreaterThan(-1);
    expect(draft).toBeGreaterThan(record);
    const top = html.slice(draft);
    for (const words of [
      'Draft reply',
      'Drafted by Nano on this device',
      'Text stayed on this device',
      // The trust line's words as one unit with its "?" (amendment A1), and their sentence form.
      'Nano’s drafts: learning (n=4)</span><span class="term-help is-static" aria-hidden="true">?</span>',
      'Nano’s drafts: learning from 4 drafts.',
      'Hi Marisol,',
    ]) {
      expect(top).toContain(words);
    }
    expect(top).toContain('class="draft-text"');
    expect(top).not.toMatch(FOCUSABLE);
  });

  test('a draft card with a runtime but interactive false draws no control; interactive is the default', () => {
    const runtime = {
      adapterKind: 'live',
      clock: { now: () => 0 },
      availability: { value: 'available' },
      draftEditFailed: { value: null },
      policy: { snapshot: () => ({ draftHeavyEditRatio: 0.3 }) },
      versionKeys: { draft: 'k' },
      stores: { trust: { snapshot: () => Promise.resolve(null) } },
    } as unknown as Parameters<typeof DraftCard>[0]['runtime'];
    const done = deviceVerified(undefined, [
      { type: 'draft.started', tier: 'device', reason: 'auto', promptHash: 'h-draft' },
      { type: 'draft.done', tier: 'device', text: 'Hi there,\n\n[your name]', latencyMs: 9000 },
    ]);
    const fixture = renderToString(h(DraftCard, { view: done, runtime, interactive: false }));
    expect(fixture).toContain('Drafted by Nano on this device');
    expect(fixture).not.toMatch(FOCUSABLE);
    // Interactive is the default: the same card with its runtime gets Copy and Regenerate.
    const live = renderToString(h(DraftCard, { view: done, runtime }));
    expect(live).toContain('Copy draft');
    expect(live).toContain('Regenerate in cloud');
    expect(live).toMatch(FOCUSABLE);
  });

  test('the front door’s record entries: only their numbers are links', () => {
    const html = renderToString(h(RecordEntries, {}));
    for (const anchor of ['where-text-goes', 'nano-earns-it', 'offline']) {
      expect(html).toContain(`id="${anchor}"`);
      // Each named with its claim (code review B IN-08).
      expect(html).toContain(`href="#${anchor}" aria-label="Link to this section: `);
    }
    expect(html.match(/<a\b/g)?.length).toBe(3);
    const examples = html.match(/<figure\b[\s\S]*?<\/figure>/g) ?? [];
    expect(examples).toHaveLength(3);
    for (const example of examples) expect(example).not.toMatch(FOCUSABLE);
    // Entry 1 is the receipt alone: the practice meter is entry 2's whiskers.
    expect(examples[0]).not.toContain('practice-meter');
  });

  test('the notice stack, every action drawn as a plain mark', () => {
    const notices = shellNotices(
      {
        ...BUSY_SHELL,
        appCheckStuck: true,
        judgeToken: false,
        updateOpened: true,
        updateFailed: false,
        workspaceFailed: false,
        start: ['unknown-sample', 'handoff'],
      },
      false,
    );
    expect(notices.length).toBeGreaterThan(5);
    const html = renderToString(h(NoticeStack, { notices, interactive: false }));
    expect(html).not.toMatch(FOCUSABLE);
    for (const notice of notices) expect(html).toContain(notice.first);
    expect(html).toContain('Reload Ratchet');
    expect(html).toContain('Dismiss notice');
  });
});

describe('the interactive shell (UI-SPEC §15.3, §9.7)', () => {
  test('the lockup as a link is named for where it goes', () => {
    expect(renderToString(h(Lockup, { href: '/app' }))).toContain('aria-label="Ratchet Workspace"');
    expect(renderToString(h(Lockup, { href: '/app?surface=panel' }))).toContain(
      'aria-label="Ratchet Workspace"',
    );
    expect(renderToString(h(Lockup, { href: '/' }))).toContain('aria-label="Ratchet home"');
  });

  test('critical notices are alerts, the rest status, and each has its one action', () => {
    const notices = shellNotices(
      {
        ...BUSY_SHELL,
        judgeToken: false,
        updateOpened: true,
        updateFailed: false,
        workspaceFailed: false,
        start: ['unknown-sample'],
      },
      false,
    );
    const html = renderToString(h(NoticeStack, { notices }));
    expect(html).toContain('data-notice="app-check" tabindex="-1"');
    for (const notice of notices) {
      const role = notice.tone === 'critical' ? 'alert' : 'status';
      expect(html).toMatch(new RegExp(`role="${role}" data-notice="${notice.id}"`));
    }
    expect(html.match(/>Reload Ratchet</g)?.length).toBe(
      notices.filter((notice) => notice.action === 'reload' || notice.action === 'update').length,
    );
    expect(html.match(/>Dismiss notice</g)?.length).toBe(1);
  });
});

describe('fixture text renders as text only (T-03-12)', () => {
  test('a hostile ticket text in the static ticket view is escaped, never read as markup', () => {
    const view = { ...LANDING_FIXTURES.views.panel, text: '<img src=x onerror=alert(1)> torn' };
    const html = renderToString(
      h(TicketView, { view, now: view.createdAt, purged: false, interactive: false }),
    );
    expect(html).toContain('&lt;img src=x onerror=alert(1)> torn');
    expect(html).not.toContain('<img');
  });

  test('a hostile example snippet is escaped, never read as markup', () => {
    const view = cloudAnswered();
    const examples = new Map([
      [
        'e-1',
        bankEntryFor({
          ticketId: 'e-1',
          cleaned: '<img src=x onerror=alert(1)> refund now',
          label: NANO,
          source: 'agent',
          version: 'v1',
          flagged: false,
          at: 10,
        }),
      ],
    ]);
    const html = renderToString(
      h(Explainer, {
        id: 'x',
        view,
        runtime: null,
        policy: recordPolicy(null),
        online: true,
        examples,
      }),
    );
    expect(html).toContain('&lt;img src=x onerror=alert(1)>');
    expect(html).not.toContain('<img');
  });
});

// The fixture-safe rule (03-02): fixture-capable modules import router values only from these
// dependency-free modules, by relative path, and only types from @ratchet/router; nothing they
// reach loads Firebase, IndexedDB or the runtime.
const SAFE_ROUTER = new Set([
  'core/trust.ts',
  'core/cue.ts',
  'core/agreement.ts',
  'prompts/taxonomy.ts',
  'prompts/clean.ts',
  'policy.ts',
]);
const BARE_ALLOWED = new Set(['preact', 'preact/hooks', '@preact/signals']);

// Every source file of the web app and the router, by its path from the repo root.
const HERE = 'apps/web/src/workspace';
const RAW = {
  ...import.meta.glob('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }),
  ...import.meta.glob('../../../../packages/router/src/**/*.ts', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
} as Record<string, string>;

// A POSIX path with "." and ".." resolved.
function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function dirOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/'));
}

const SOURCES = new Map(
  Object.entries(RAW).map(([key, source]) => [normalize(`${HERE}/${key}`), source]),
);
const WEB_SRC = 'apps/web/src/';
const ROUTER_SRC = 'packages/router/src/';
const ENTRIES = [
  'receipt.tsx',
  'practice-meter.tsx',
  'trust-whisker.tsx',
  'term-help.tsx',
  'explainer.tsx',
  'record-card.tsx',
  // The draft card (plan 03-12), which plan 03-14 draws on the front door.
  'draft-card.tsx',
  // The shell's fixture-capable parts (plan 03-07): the strip, its lockup and the notice stack.
  'status-strip.tsx',
  'notice-stack.tsx',
  '../brand/lockup.tsx',
  // On-device AI's card and its pure state (plan 03-08).
  'on-device-card.tsx',
  'on-device-state.ts',
  // The front door (plan 03-09): it sits in the entry chunk with the ticket view it draws.
  'ticket-view.tsx',
  '../landing/landing.tsx',
  '../landing/docked-panel.tsx',
  '../landing/record-entries.tsx',
  '../landing/fixtures.ts',
].map((file) => normalize(`${HERE}/${file}`));

type ImportRef = { from: string; typeOnly: boolean };

// Every import and re-export in a module, and whether it brings in types only.
function importsOf(source: string): ImportRef[] {
  const refs: ImportRef[] = [];
  const statement = /^\s*(import|export)\s+(type\s+)?([^;]*?)\s+from\s+'([^']+)'/gm;
  for (const match of source.matchAll(statement)) {
    const [, , typeKeyword, clause = '', from = ''] = match;
    const named = /\{([^}]*)\}/.exec(clause)?.[1];
    const bare = clause
      .replace(/\{[^}]*\}/, '')
      .replace(/,/g, '')
      .trim();
    const allTypes =
      named !== undefined &&
      bare === '' &&
      named
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .every((part) => part.startsWith('type '));
    refs.push({ from, typeOnly: typeKeyword !== undefined || allTypes });
  }
  for (const match of source.matchAll(/^\s*import\s+'([^']+)'/gm)) {
    refs.push({ from: match[1] ?? '', typeOnly: false });
  }
  return refs;
}

function problemsIn(file: string, seen: Set<string>, problems: string[]): void {
  if (seen.has(file)) return;
  seen.add(file);
  const source = SOURCES.get(file);
  if (source === undefined) {
    problems.push(`${file}: not found`);
    return;
  }
  for (const ref of importsOf(source)) {
    if (ref.from.endsWith('.css')) continue;
    if (!ref.from.startsWith('.')) {
      if (ref.from === '@ratchet/router' && !ref.typeOnly) {
        problems.push(`${file}: a value from @ratchet/router`);
      } else if (ref.from !== '@ratchet/router' && !BARE_ALLOWED.has(ref.from)) {
        problems.push(`${file}: ${ref.from}`);
      }
      continue;
    }
    if (ref.typeOnly) continue;
    const target = normalize(`${dirOf(file)}/${ref.from}`);
    if (target.startsWith(ROUTER_SRC)) {
      const inRouter = target.slice(ROUTER_SRC.length);
      if (!SAFE_ROUTER.has(inRouter)) problems.push(`${file}: router ${inRouter}`);
      else problemsIn(target, seen, problems);
      continue;
    }
    const inWeb = target.slice(WEB_SRC.length);
    if (/^(app|adapters|dev)\//.test(inWeb) || /^platform\/firebase/.test(inWeb)) {
      problems.push(`${file}: ${inWeb}`);
      continue;
    }
    problemsIn(target, seen, problems);
  }
}

describe('the fixture-safe rule', () => {
  test('the import walk reads type-only, value and side-effect imports', () => {
    expect(
      importsOf(
        "import type { A } from 'x';\nimport { type B, type C } from 'y';\nimport { D, type E } from 'z';\nimport './a.css';\nexport { F } from 'w';",
      ),
    ).toEqual([
      { from: 'x', typeOnly: true },
      { from: 'y', typeOnly: true },
      { from: 'z', typeOnly: false },
      { from: 'w', typeOnly: false },
      { from: './a.css', typeOnly: false },
    ]);
  });

  test('every fixture-capable module reaches only fixture-safe values', () => {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const entry of ENTRIES) problemsIn(entry, seen, problems);
    expect(problems).toEqual([]);
    // The walk really went through the shared modules and into the router's safe ones.
    expect([...seen]).toEqual(
      expect.arrayContaining([
        'apps/web/src/workspace/explain-text.ts',
        'apps/web/src/workspace/receipt-text.ts',
        'apps/web/src/workspace/meter-text.ts',
        'apps/web/src/workspace/glossary.ts',
        'packages/router/src/core/trust.ts',
        'packages/router/src/policy.ts',
        'apps/web/src/workspace/strip-items.ts',
        'apps/web/src/brand/mark.ts',
        'apps/web/src/workspace/live-regions.tsx',
        'apps/web/src/workspace/samples.ts',
        'apps/web/src/landing/fixtures.ts',
      ]),
    );
  });
});
