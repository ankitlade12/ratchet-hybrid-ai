import { signInAnonymously } from 'firebase/auth';
import { useEffect, useRef, useState } from 'preact/hooks';
import { checkAnonUid } from '../diagnostics/checks/identity.ts';
import { checkIdbMarker } from '../diagnostics/checks/storage.ts';
import { pageState } from '../diagnostics/page.ts';
import type { Secret } from '../diagnostics/redact.ts';
import { type CheckResult, type Detail, newRunId, runCheck } from '../diagnostics/run.ts';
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
  const [surface] = useState(() => surfaceOf(window));
  const [runId] = useState(newRunId);
  const [checks, setChecks] = useState<readonly CheckResult[]>([]);
  // Raw values kept only for the payload's redaction guard; never rendered or stored.
  const secrets = useRef<{ uid: Secret }>({ uid: null });

  useEffect(() => {
    announceReady(window);
    let live = true;
    const record = (check: CheckResult) => {
      if (live) setChecks((all) => [...all, check]);
    };
    const run = async () => {
      record(await runCheck('idb-marker', () => checkIdbMarker(surface, runId)));
      record(
        await runCheck('anon-uid', async () => {
          const { auth } = getFirebase();
          const { uid, ...outcome } = await checkAnonUid(auth, signInAnonymously);
          secrets.current.uid = uid;
          return outcome;
        }),
      );
    };
    void run();
    return () => {
      live = false;
    };
  }, [surface, runId]);

  const state = pageState({ checks });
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
