import type { ShellFacts } from '@ratchet/bridge';
import { signInAnonymously } from 'firebase/auth';
import { useEffect, useRef, useState } from 'preact/hooks';
import { checkAppCheckToken } from '../diagnostics/checks/appcheck.ts';
import { browserClipboard, copyPayload, countCopyEvents } from '../diagnostics/checks/clipboard.ts';
import {
  checkFramedBy,
  checkFreshLoad,
  checkPromptApi,
  promptApiDeps,
} from '../diagnostics/checks/environment.ts';
import {
  checkAnonUid,
  checkGoogleLink,
  linkGoogleWithPopup,
} from '../diagnostics/checks/identity.ts';
import { checkPanelGesture, checkSelectionHandoff } from '../diagnostics/checks/shell.ts';
import { checkIdbMarker } from '../diagnostics/checks/storage.ts';
import {
  type LoadCheckId,
  type PagePlan,
  pageState,
  planPage,
  upsertCheck,
} from '../diagnostics/page.ts';
import type { Secret } from '../diagnostics/redact.ts';
import {
  buildPayload,
  type CheckOutcome,
  type CheckResult,
  type Detail,
  newRunId,
  type PayloadInput,
  runCheck,
  serializePayload,
} from '../diagnostics/run.ts';
import { announceReady, listenToShell, surfaceOf } from '../platform/embed.ts';
import { type FirebaseServices, getFirebase } from '../platform/firebase.ts';

// How long the panel waits for a handoff once the load checks are done, as spike 002 did.
const HANDOFF_WAIT_MS = 2_500;

function detailSummary(detail: Detail): string {
  return Object.entries(detail)
    .map(([key, value]) => `${key} ${String(value)}`)
    .join(', ');
}

// The on-page payload for a manual Cmd+C copy, built and checked exactly as the button's is, or
// why it was refused. The refusals are this app's own fixed messages, never a value.
function manualPayloadText(
  content: Omit<PayloadInput, 'copiedBy'>,
  secrets: readonly Secret[],
): string {
  try {
    return serializePayload(buildPayload({ ...content, copiedBy: 'manual' }, secrets));
  } catch (error) {
    return error instanceof Error ? error.message : 'diagnostics: payload refused';
  }
}

export function Diagnostics() {
  const [plan] = useState(() => planPage(window.location.search));
  return plan.probe ? <FrameProbe childFrames={plan.childFrames} /> : <CheckRun plan={plan} />;
}

// Probe mode (?probe=frame): one line and the child frames, and nothing else. No Firebase
// service starts, no check runs and nothing is posted.
function FrameProbe({ childFrames }: { childFrames: number }) {
  return (
    <main>
      <p>Frame probe.</p>
      {Array.from({ length: childFrames }, (_, i) => (
        <iframe key={i} src="about:blank" title="Frame probe" />
      ))}
    </main>
  );
}

function CheckRun({ plan }: { plan: PagePlan }) {
  const [surface] = useState(() => surfaceOf(window));
  const [runId] = useState(newRunId);
  const [checks, setChecks] = useState<readonly CheckResult[]>([]);
  const [shell, setShell] = useState<ShellFacts | null>(null);
  const [linking, setLinking] = useState(false);
  // Firebase once a check has started it, and the raw values kept only for the payload's
  // redaction guard, never rendered.
  const firebase = useRef<FirebaseServices | null>(null);
  const secrets = useRef<{ uid: Secret; token: Secret }>({ uid: null, token: null });
  const copyEvents = useRef<{ count(): number } | null>(null);

  useEffect(() => {
    let live = true;
    const record = (check: CheckResult) => {
      if (live) setChecks((all) => upsertCheck(all, check));
    };
    const services = () => {
      firebase.current ??= getFirebase();
      return firebase.current;
    };

    // The shell's latest facts and the latest handoff's stats. The handoff's text goes no
    // further than checkSelectionHandoff (C-17).
    let facts: ShellFacts | null = null;
    let handoff: CheckOutcome | null = null;
    let shellChecksOn = false;
    let handoffArrived: () => void = () => undefined;
    const firstHandoff = new Promise<void>((resolve) => {
      handoffArrived = resolve;
    });
    const recordShellChecks = async () => {
      record(await runCheck('selection-handoff', () => handoff ?? checkSelectionHandoff(null)));
      record(await runCheck('panel-gesture', () => checkPanelGesture(facts)));
    };
    // Attached before ready is announced: ready means the listener is attached (ARCH §7). Once
    // the shell checks are first recorded, newer facts or another handoff record them again, so
    // the payload always reflects the latest.
    const stopListening = listenToShell(window, {
      onHandoff: (message) => {
        handoff = checkSelectionHandoff(message);
        handoffArrived();
        if (shellChecksOn) void recordShellChecks();
      },
      onShellFacts: (latest) => {
        facts = latest;
        if (live) setShell(latest);
        if (shellChecksOn) void recordShellChecks();
      },
    });
    announceReady(window);
    const counter = countCopyEvents(document);
    copyEvents.current = counter;

    // Firebase starts inside the first check that needs it, App Check's, and a failure to start
    // is recorded as each such check's code.
    const runners: Record<LoadCheckId, () => CheckOutcome | Promise<CheckOutcome>> = {
      'fresh-load': checkFreshLoad,
      'appcheck-token': async () => {
        const { token, ...outcome } = await checkAppCheckToken(services().appCheck);
        secrets.current.token = token;
        return outcome;
      },
      'idb-marker': () => checkIdbMarker(surface, runId),
      'anon-uid': async () => {
        const { uid, ...outcome } = await checkAnonUid(services().auth, signInAnonymously);
        secrets.current.uid = uid;
        return outcome;
      },
      'prompt-api': () => checkPromptApi(promptApiDeps(services().app)),
      'framed-by': () => checkFramedBy(surface),
    };
    const run = async () => {
      for (const id of plan.checks) {
        const check = await runCheck(id, runners[id]);
        if (!live) return;
        record(check);
      }
      if (surface !== 'panel') return;
      // prompt-api can take up to its 60 s timeout, so the handoff has usually arrived by now.
      await Promise.race([
        firstHandoff,
        new Promise((resolve) => setTimeout(resolve, HANDOFF_WAIT_MS)),
      ]);
      if (!live) return;
      shellChecksOn = true;
      await recordShellChecks();
    };
    void run();
    return () => {
      live = false;
      stopListening();
      counter.stop();
    };
  }, [plan, surface, runId]);

  // What a payload reports, and the raw uid and App Check token every payload is checked against
  // before it leaves the page.
  const content = { runId, surface, checks, shell };
  const payloadSecrets = (): Secret[] => [
    secrets.current.uid,
    secrets.current.token,
    firebase.current?.auth.currentUser?.uid,
  ];

  // The link is reached before any await, inside the click's user activation (S12).
  const signIn = async () => {
    const pending = runCheck('google-link', () =>
      checkGoogleLink(getFirebase().auth, linkGoogleWithPopup),
    );
    setLinking(true);
    const check = await pending;
    setLinking(false);
    setChecks((all) => upsertCheck(all, check));
  };

  // The clipboard write is reached before any await, inside the click's user activation (S12).
  const copy = async () => {
    const check = await runCheck('copy', () =>
      copyPayload(browserClipboard, content, payloadSecrets(), copyEvents.current?.count() ?? 0),
    );
    setChecks((all) => upsertCheck(all, check));
  };

  const hasUser = firebase.current?.auth.currentUser != null;
  const state = pageState({ surface, checks, hasUser });
  return (
    <main>
      <h1>Ratchet diagnostics</h1>
      <p>
        Surface: {surface}. Run: {runId}.
      </p>
      <ul>
        {checks.map((check) => (
          <li key={check.id} class={check.ok ? 'ok' : 'fail'}>
            {check.id} {check.ok ? 'pass' : 'fail'} ({check.ms} ms): {detailSummary(check.detail)}
          </li>
        ))}
      </ul>
      {state.checksDone && (
        <p>
          checks done: {state.passed}/{state.total} passed
        </p>
      )}
      <p>
        <button
          type="button"
          disabled={!state.signInEnabled || linking}
          onClick={() => void signIn()}
        >
          Sign in with Google
        </button>{' '}
        <button type="button" onClick={() => void copy()}>
          Copy results
        </button>
      </p>
      <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', userSelect: 'all' }}>
        {manualPayloadText(content, payloadSecrets())}
      </pre>
    </main>
  );
}
