import { signInAnonymously } from 'firebase/auth';
import { useEffect, useRef, useState } from 'preact/hooks';
import { checkAppCheckToken } from '../diagnostics/checks/appcheck.ts';
import {
  checkFramedBy,
  checkFreshLoad,
  checkPromptApi,
  promptApiDeps,
} from '../diagnostics/checks/environment.ts';
import { checkAnonUid } from '../diagnostics/checks/identity.ts';
import { checkIdbMarker } from '../diagnostics/checks/storage.ts';
import { type LoadCheckId, type PagePlan, pageState, planPage } from '../diagnostics/page.ts';
import type { Secret } from '../diagnostics/redact.ts';
import {
  type CheckOutcome,
  type CheckResult,
  type Detail,
  newRunId,
  runCheck,
} from '../diagnostics/run.ts';
import { announceReady, surfaceOf } from '../platform/embed.ts';
import { getFirebase } from '../platform/firebase.ts';

function navigationType(): string {
  const entry = performance.getEntriesByType('navigation')[0];
  return entry instanceof PerformanceNavigationTiming ? entry.type : 'unknown';
}

function detailSummary(detail: Detail): string {
  return Object.entries(detail)
    .map(([key, value]) => `${key} ${String(value)}`)
    .join(', ');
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
  // Raw values kept only for the payload's redaction guard; never rendered.
  const secrets = useRef<{ uid: Secret; token: Secret }>({ uid: null, token: null });

  useEffect(() => {
    announceReady(window);
    let live = true;
    // Firebase starts inside the first check that needs it, App Check's, and a failure to start
    // is recorded as each such check's code.
    const runners: Record<LoadCheckId, () => CheckOutcome | Promise<CheckOutcome>> = {
      'fresh-load': checkFreshLoad,
      'appcheck-token': async () => {
        const { token, ...outcome } = await checkAppCheckToken(getFirebase().appCheck);
        secrets.current.token = token;
        return outcome;
      },
      'idb-marker': () => checkIdbMarker(surface, runId),
      'anon-uid': async () => {
        const { uid, ...outcome } = await checkAnonUid(getFirebase().auth, signInAnonymously);
        secrets.current.uid = uid;
        return outcome;
      },
      'prompt-api': () => checkPromptApi(promptApiDeps(getFirebase().app)),
      'framed-by': () => checkFramedBy(surface),
    };
    const run = async () => {
      for (const id of plan.checks) {
        const check = await runCheck(id, runners[id]);
        if (!live) return;
        setChecks((all) => [...all, check]);
      }
    };
    void run();
    return () => {
      live = false;
    };
  }, [plan, surface, runId]);

  const state = pageState({ surface, checks, hasUser: false });
  return (
    <main>
      <h1>Ratchet diagnostics</h1>
      <p>
        Surface: {surface}. Run: {runId}. Navigation: {navigationType()}.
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
    </main>
  );
}
