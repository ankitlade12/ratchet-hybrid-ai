// Settings (/app/settings; UI-SPEC §13): the page's status strip, whose text button reads
// "Workspace" here, then the h1 "Settings" and one column of section cards: S1, On-device AI (the
// OnDeviceCard in every §12 state, without "Keep using the cloud", and "Check availability again"),
// trust on this device (S2), the example bank (S3), judge access (S4), how Ratchet decides (S5),
// S6, This build (W19's line and "Keyboard shortcuts"), and S7, Privacy (plan 04-07: a card that
// leads to the privacy page). S2 and S3 read the stores again whenever the bank or trust changes.
// The page
// boots the same runtime and shell as the Workspace, so a ticket open there is untouched, and the
// strip's link lands on #on-device-ai. Its notice stack shows the re-proving notices too (W18), and
// in the side panel the site-access notice (§14), from the shell bridge the Workspace started: the
// panel keeps one document for both pages, so Settings reads that bridge's facts.
import { useEffect, useId, useState } from 'preact/hooks';
import { useLocation } from 'preact-iso';
import { readCategoryTime } from '../adapters/category-latency.ts';
import { StorageUnavailable, startWorkspace } from '../app/live-root.ts';
import { pageShell, updateOpened } from '../app/page-shell.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { runningShellBridge } from '../app/shell-bridge.ts';
import { readShell } from '../app/shell-state.ts';
import { dismissTrustNotice, NOTICE_PREFIX, trustNotices } from '../app/trust-notices.ts';
import { errorCode, reportFailure } from '../platform/errors.ts';
import { hasJudgeToken } from '../platform/judge-token.ts';
import { swUpdate } from '../platform/sw-update.ts';
import { startTeamPlane } from '../team/team-plane.ts';
import { NoticeStack } from '../workspace/notice-stack.tsx';
import { type Notice, type NoticeId, shellNotices } from '../workspace/notices.ts';
import { type CategoryTime, OnDeviceCard, type WarmUp } from '../workspace/on-device-card.tsx';
import { onDeviceState } from '../workspace/on-device-state.ts';
import { SHORTCUTS_ID, ShortcutsPopover } from '../workspace/shortcuts-popover.tsx';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { stripItems } from '../workspace/strip-items.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import { TestAdapterBand } from '../workspace/test-band.tsx';
import { useSiteAccess } from '../workspace/use-site-access.ts';
import { BANK_ANCHOR, BankSection } from './bank-section.tsx';
import { JudgeAccess } from './judge-access.tsx';
import { POLICY_ANCHOR, PolicySection } from './policy-section.tsx';
import { PrivacySection } from './privacy-section.tsx';
import { TrustSection } from './trust-section.tsx';
import { useSettingsChanges } from './use-store-read.ts';
import './settings.css';

type Boot =
  | { kind: 'starting' }
  | { kind: 'ready'; runtime: WorkspaceRuntime }
  | { kind: 'failed'; storage: boolean };

// W19: which answers this build gives; a test build's line is the test band's (04-UI-SPEC §14).
function buildLine(adapterKind: WorkspaceRuntime['adapterKind']): string {
  return adapterKind === 'scripted'
    ? 'Test build: answers and team data are scripted, not Gemini or Firestore.'
    : 'Live: answers come from Gemini Nano and Gemini through Firebase AI Logic.';
}

// Plan 03-10 keeps the last warm-up in meta warmup:last ({ coldMs, warmFirstTextMs, at }); O2 shows
// it once both times are measured.
async function readWarmUp(runtime: WorkspaceRuntime): Promise<WarmUp | null> {
  try {
    const value = (await runtime.db.get('meta', 'warmup:last'))?.value;
    if (typeof value !== 'object' || value === null) return null;
    const { coldMs, warmFirstTextMs } = value as Record<string, unknown>;
    return typeof coldMs === 'number' &&
      Number.isFinite(coldMs) &&
      typeof warmFirstTextMs === 'number' &&
      Number.isFinite(warmFirstTextMs)
      ? { coldMs, warmMs: warmFirstTextMs }
      : null;
  } catch (error) {
    reportFailure('warm-up read', error);
    return null;
  }
}

// The live time to category (meta latency:category); none when it can't be read.
async function readCategory(runtime: WorkspaceRuntime): Promise<CategoryTime | null> {
  try {
    return await readCategoryTime(runtime.db);
  } catch (error) {
    reportFailure('category time read', error);
    return null;
  }
}

export function Settings() {
  const [boot, setBoot] = useState<Boot>({ kind: 'starting' });
  const [warmUp, setWarmUp] = useState<WarmUp | null>(null);
  const [categoryTime, setCategoryTime] = useState<CategoryTime | null>(null);
  // Panel-only links keep the ?surface=panel hint (§7).
  const [panelHint] = useState(
    () => new URLSearchParams(location.search).get('surface') === 'panel',
  );
  // Whether a judge token is stored, read once: saving or removing one reloads the page (D-28).
  const [judgeToken] = useState(() => hasJudgeToken());
  const [focusRequest, setFocusRequest] = useState<{ id: NoticeId } | null>(null);
  // "{n} more notices" asked to show every re-proving notice (W18).
  const [allReproving, setAllReproving] = useState(false);
  const onDeviceId = useId();
  const buildId = useId();

  useEffect(() => {
    let live = true;
    startWorkspace().then(
      (runtime) => {
        if (!live) return;
        pageShell.attach(runtime);
        setBoot({ kind: 'ready', runtime });
        void runtime.probeAvailability();
        // After the first paint, the team plane (D-01): the policy's team layer follows it, so S5
        // tags what the team's lead set and hears each team snapshot (D-31).
        startTeamPlane({ db: runtime.db });
      },
      (error: unknown) => {
        console.error(`Ratchet: Settings failed to start (${errorCode(error)})`);
        if (live) setBoot({ kind: 'failed', storage: error instanceof StorageUnavailable });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // The strip's on-device link names #on-device-ai, its kill-switch item #how-ratchet-decides (plan
  // 04-05), and the privacy page's "Settings" link #example-bank (plan 04-07). Opening Settings, the
  // browser's own jump ran before this page drew it; on Settings itself, the router pushes the URL
  // with no jump at all. Either way the page scrolls to the one the URL names (code review B
  // IN-10).
  const { url } = useLocation();
  useEffect(() => {
    const anchor = location.hash.slice(1);
    if (anchor === 'on-device-ai' || anchor === POLICY_ANCHOR || anchor === BANK_ANCHOR) {
      document.getElementById(anchor)?.scrollIntoView();
    }
  }, [url]);

  useEffect(() => {
    if (focusRequest === null) return;
    document.querySelector<HTMLElement>(`[data-notice="${focusRequest.id}"]`)?.focus();
  }, [focusRequest]);

  const runtime = boot.kind === 'ready' ? boot.runtime : null;
  const availability = runtime?.availability.value ?? 'checking';
  const [changes, changed] = useSettingsChanges(runtime);
  // The side panel's withheld site access (§14, D-32). The Workspace starts the shell bridge; in a
  // tab, or before the Workspace has started it, there is none, and the notice has nothing to say.
  const { siteAccess, siteAccessDismissed, dismissSiteAccess } = useSiteAccess(
    runtime,
    runningShellBridge(window),
  );

  // A notice's one action, only ever from a click (§9.7): the update's "Reload Ratchet" applies the
  // waiting version, any other "Reload Ratchet" reloads the page, "Dismiss notice" forgets a
  // re-proving notice or the panel's site-access notice, and "{n} more notices" shows them all.
  function runNoticeAction(notice: Notice): void {
    if (notice.action === 'update') void swUpdate.reload();
    else if (notice.action === 'reload') location.reload();
    else if (notice.action === 'expand') setAllReproving(true);
    else if (notice.id === 'site-access') dismissSiteAccess();
    else if (notice.id.startsWith(NOTICE_PREFIX) && runtime !== null) {
      void dismissTrustNotice(runtime.db, notice.id).catch((error: unknown) =>
        reportFailure('notice dismissal', error),
      );
    }
  }
  // The last warm-up and the live time to category, once Nano is ready.
  useEffect(() => {
    if (runtime === null || availability !== 'available') return;
    let live = true;
    void readWarmUp(runtime).then((value) => {
      if (live) setWarmUp(value);
    });
    void readCategory(runtime).then((value) => {
      if (live) setCategoryTime(value);
    });
    return () => {
      live = false;
    };
  }, [runtime, availability]);

  const shellView = readShell(pageShell);
  const surface = panelHint ? 'panel' : 'tab';
  const notices = shellNotices(
    {
      ...shellView,
      judgeToken,
      updateOpened: updateOpened.value,
      updateFailed: swUpdate.failed.value,
      workspaceFailed: boot.kind === 'failed' && !boot.storage,
      start: [],
      reproving: trustNotices.value,
      allReproving,
      siteAccess,
      siteAccessDismissed,
    },
    null,
  );
  const state =
    runtime === null
      ? null
      : onDeviceState({ ...runtime.onDevice.value, availability, now: runtime.clock.now() });

  return (
    <>
      <TestAdapterBand adapterKind={runtime?.adapterKind ?? null} />
      <StatusStrip
        items={stripItems(shellView, surface)}
        page="settings"
        surface={surface}
        onOpenUpdate={() => {
          updateOpened.value = true;
          setFocusRequest({ id: 'update' });
        }}
        onFocusNotice={(id) => setFocusRequest({ id })}
      />
      <main class="settings">
        <h1 class="settings-title">Settings</h1>
        <NoticeStack notices={notices} onAction={runNoticeAction} class="settings-notices" />
        <section
          id="on-device-ai"
          class="card settings-section"
          aria-labelledby={`${onDeviceId}-title`}
        >
          <h2 class="card-title">
            <span id={`${onDeviceId}-title`}>On-device AI</span>
            <TermHelp term="On-device AI" />
          </h2>
          <OnDeviceCard
            id={state?.id ?? 'O1'}
            progress={runtime?.onDevice.value.progress ?? null}
            where="settings"
            warmUp={warmUp}
            categoryTime={categoryTime}
            scripted={runtime?.adapterKind === 'scripted'}
            // Synchronously inside the click: the download starts within the gesture (D-27).
            onEnable={() => void runtime?.enableOnDevice()}
          />
          <p class="settings-actions">
            <button
              type="button"
              class="text-button"
              onClick={() => void runtime?.probeAvailability()}
            >
              Check availability again
            </button>
          </p>
        </section>
        <TrustSection runtime={runtime} changes={changes} />
        <BankSection runtime={runtime} changes={changes} onChanged={changed} />
        <JudgeAccess />
        <PolicySection runtime={runtime} surface={surface} />
        <section class="card settings-section" aria-labelledby={`${buildId}-title`}>
          <h2 id={`${buildId}-title`} class="card-title">
            This build
          </h2>
          {runtime === null ? (
            <span class="skeleton-line" aria-hidden="true" />
          ) : (
            <p class="settings-line">{buildLine(runtime.adapterKind)}</p>
          )}
          <p class="settings-actions">
            <button type="button" class="text-button" popovertarget={SHORTCUTS_ID}>
              Keyboard shortcuts
            </button>
          </p>
        </section>
        <PrivacySection surface={surface} />
      </main>
      <ShortcutsPopover />
    </>
  );
}
