// The Team page (/app/team; 04-UI-SPEC §12, the team brief's task-first chooser): the visitor's next
// task leads, never a profile. It boots the page's runtime and shell as Settings does, starts the
// team plane (the anonymous sandbox, D-01) and the metrics (whose pass runs before an identity
// change, D-03), and draws T1's states from the plane:
// - 0, no session yet: "Starting your sandbox…", then "Your sandbox" and "Your account";
// - A and B, the sandbox only (anonymous or Google): the chooser, then the sandbox and the account;
// - C, the lead of a real team: the team header and the invite, then the account;
// - D, an agent: the team header, then the account.
// ?join=<code> preselects Join with the code, ?task=create preselects Create; each leaves the URL
// once handled. Names are inserted as text and wrap anywhere (§18.4).
import type { Ref } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { StorageUnavailable, startWorkspace } from '../app/live-root.ts';
import { pageShell, updateOpened } from '../app/page-shell.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { readShell } from '../app/shell-state.ts';
import { startMetrics } from '../metrics/metrics-root.ts';
import { errorCode } from '../platform/errors.ts';
import { hasJudgeToken } from '../platform/judge-token.ts';
import { swUpdate } from '../platform/sw-update.ts';
import { announce } from '../workspace/live-regions.tsx';
import { NoticeStack } from '../workspace/notice-stack.tsx';
import { type Notice, type NoticeId, shellNotices } from '../workspace/notices.ts';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { type StripSurface, stripItems } from '../workspace/strip-items.ts';
import { TestAdapterBand } from '../workspace/test-band.tsx';
import { AccountSection } from './account-section.tsx';
import type { GoogleSignIn } from './auth-session.ts';
import { Chooser, type TeamTask } from './chooser.tsx';
import { CreateTeam } from './create-team.tsx';
import { InviteCard } from './invite-card.tsx';
import { JoinTeam } from './join-team.tsx';
import {
  type CurrentTeam,
  type SessionState,
  startTeamPlane,
  type TeamPlane,
} from './team-plane.ts';
import {
  joined,
  LEAD_CANT_LEAVE,
  OPEN_DASHBOARD,
  roleLine,
  SANDBOX_BODY,
  SANDBOX_TITLE,
  SANDBOX_WAITS_ONLINE,
  STARTING_SANDBOX,
  TEAM_TITLE,
  teamReady,
} from './team-text.ts';
import './team-page.css';

type Boot =
  | { kind: 'starting' }
  | { kind: 'ready'; runtime: WorkspaceRuntime; plane: TeamPlane }
  | { kind: 'failed'; storage: boolean };

// T1's states, and 'loading' while a session exists but its team isn't known yet.
export type TeamPageState = '0' | 'loading' | 'A' | 'B' | 'C' | 'D';

export function teamPageState(
  session: SessionState | null,
  team: CurrentTeam | null,
): TeamPageState {
  if (session?.kind !== 'ready') return '0';
  if (team === null) return 'loading';
  if (team.sandbox) return session.isAnonymous ? 'A' : 'B';
  return team.role === 'lead' ? 'C' : 'D';
}

type Arrival = { join: string | null; task: string | null };

function readArrival(): Arrival {
  const params = new URLSearchParams(location.search);
  return { join: params.get('join'), task: params.get('task') };
}

// The URL without one of its arrival parameters, the panel's hint and the rest kept.
export function dropParam(name: string): void {
  const url = new URL(location.href);
  if (!url.searchParams.has(name)) return;
  url.searchParams.delete(name);
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

export function dashboardHref(surface: StripSurface): string {
  return surface === 'panel' ? '/app/dashboard?surface=panel' : '/app/dashboard';
}

function SandboxSection({ surface }: { surface: StripSurface }) {
  const titleId = useId();
  return (
    <section class="card team-section" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        {SANDBOX_TITLE}
      </h2>
      <p class="team-line">{SANDBOX_BODY}</p>
      <p class="team-line">
        <a class="text-button" href={dashboardHref(surface)}>
          {OPEN_DASHBOARD}
        </a>
      </p>
    </section>
  );
}

function TeamHeader({
  team,
  surface,
  titleRef,
}: {
  team: CurrentTeam;
  surface: StripSurface;
  titleRef: Ref<HTMLHeadingElement>;
}) {
  return (
    <section class="card team-section team-header" aria-labelledby="team-header-title">
      <h2 ref={titleRef} id="team-header-title" class="card-title team-name-text" tabIndex={-1}>
        {team.name}
      </h2>
      <p class="team-line is-secondary">{roleLine(team.role, team.since, Date.now())}</p>
      <p class="team-line">
        <a class="text-button" href={dashboardHref(surface)}>
          {OPEN_DASHBOARD}
        </a>
      </p>
      {team.role === 'lead' && <p class="team-line is-secondary">{LEAD_CANT_LEAVE}</p>}
    </section>
  );
}

export function TeamPage() {
  const [boot, setBoot] = useState<Boot>({ kind: 'starting' });
  const [panelHint] = useState(
    () => new URLSearchParams(location.search).get('surface') === 'panel',
  );
  const [arrival] = useState(readArrival);
  const [task, setTask] = useState<TeamTask | null>(
    arrival.join !== null ? 'join' : arrival.task === 'create' ? 'create' : null,
  );
  const [code, setCode] = useState(arrival.join ?? '');
  const [autoFind, setAutoFind] = useState(arrival.join !== null);
  const [firstName, setFirstName] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [focusCreateInvite, setFocusCreateInvite] = useState(false);
  const [judgeToken] = useState(() => hasJudgeToken());
  const [focusRequest, setFocusRequest] = useState<{ id: NoticeId } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const teamTitle = useRef<HTMLHeadingElement>(null);
  const [focusTeamTitle, setFocusTeamTitle] = useState(false);

  // After an in-app navigation, the page's h1 takes focus (UI-SPEC §7.2).
  useEffect(() => {
    if (document.documentElement.dataset.navigated === 'true') title.current?.focus();
  }, []);

  useEffect(() => {
    let live = true;
    startWorkspace().then(
      (runtime) => {
        if (!live) return;
        pageShell.attach(runtime);
        const plane = startTeamPlane({ db: runtime.db });
        // The metrics' best-effort pass runs before any identity change this page makes (D-03).
        startMetrics({ db: runtime.db, plane });
        setBoot({ kind: 'ready', runtime, plane });
        void runtime.probeAvailability();
      },
      (error: unknown) => {
        console.error(`Ratchet: the Team page failed to start (${errorCode(error)})`);
        if (live) setBoot({ kind: 'failed', storage: error instanceof StorageUnavailable });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (focusRequest === null) return;
    document.querySelector<HTMLElement>(`[data-notice="${focusRequest.id}"]`)?.focus();
  }, [focusRequest]);

  const plane = boot.kind === 'ready' ? boot.plane : null;
  const runtime = boot.kind === 'ready' ? boot.runtime : null;
  const session = plane?.session.value ?? null;
  const team = plane?.current.value ?? null;
  const ready = session?.kind === 'ready' ? session : null;
  const state = teamPageState(session, team);
  const shellView = readShell(pageShell);
  const surface: StripSurface = panelHint ? 'panel' : 'tab';
  const appCheckBlocked = shellView.cloud.appCheckBlocked;

  // Joining moves focus to the team header's title (§16).
  useEffect(() => {
    if (focusTeamTitle && state === 'D') {
      teamTitle.current?.focus();
      setFocusTeamTitle(false);
    }
  }, [focusTeamTitle, state]);

  const notices = shellNotices(
    {
      ...shellView,
      judgeToken,
      updateOpened: updateOpened.value,
      updateFailed: swUpdate.failed.value,
      workspaceFailed: boot.kind === 'failed' && !boot.storage,
      start: [],
    },
    null,
  );

  function runNoticeAction(notice: Notice): void {
    if (notice.action === 'update') void swUpdate.reload();
    else if (notice.action === 'reload') location.reload();
  }

  function signedIn(result: GoogleSignIn): void {
    setFirstName(result.firstName);
  }

  function say(message: string): void {
    setStatus(message);
    announce(message);
  }

  const chooser = plane !== null && ready !== null && (state === 'A' || state === 'B') && (
    <Chooser
      task={task}
      onTask={(next) => {
        setTask(next);
        if (next !== 'create') dropParam('task');
      }}
    >
      {task === 'create' ? (
        <CreateTeam
          plane={plane}
          session={ready}
          firstName={firstName}
          appCheckBlocked={appCheckBlocked}
          onSignedIn={signedIn}
          onCreated={(created) => {
            dropParam('task');
            setTask(null);
            say(teamReady(created.name));
            setFocusCreateInvite(true);
          }}
        />
      ) : task === 'join' ? (
        <JoinTeam
          plane={plane}
          session={ready}
          code={code}
          onCode={setCode}
          autoFind={autoFind}
          onAutoFind={setAutoFind}
          firstName={firstName}
          appCheckBlocked={appCheckBlocked}
          onSignedIn={signedIn}
          onJoined={(teamName) => {
            dropParam('join');
            setTask(null);
            setCode('');
            say(joined(teamName));
            setFocusTeamTitle(true);
          }}
          onKeepSandbox={() => dropParam('join')}
        />
      ) : null}
    </Chooser>
  );

  return (
    <>
      <TestAdapterBand adapterKind={runtime?.adapterKind ?? null} />
      <StatusStrip
        items={stripItems(shellView, surface)}
        page="team"
        surface={surface}
        onOpenUpdate={() => {
          updateOpened.value = true;
          setFocusRequest({ id: 'update' });
        }}
        onFocusNotice={(id) => setFocusRequest({ id })}
      />
      <main class="team">
        <h1 ref={title} class="team-title" tabIndex={-1}>
          {TEAM_TITLE}
        </h1>
        <NoticeStack notices={notices} onAction={runNoticeAction} class="team-notices" />
        <div class="team-leading">
          {status !== null && <p class="team-status">{status}</p>}
          {state === '0' && (
            <p class="team-line is-secondary">
              {session?.kind === 'waiting-online' ? SANDBOX_WAITS_ONLINE : STARTING_SANDBOX}
            </p>
          )}
          {state === 'loading' && (
            <div class="card" aria-hidden="true">
              <span class="skeleton-line" />
              <span class="skeleton-line" />
              <span class="skeleton-line" />
            </div>
          )}
          {chooser}
          {team !== null && (state === 'C' || state === 'D') && (
            <TeamHeader team={team} surface={surface} titleRef={teamTitle} />
          )}
          {plane !== null && ready !== null && team !== null && state === 'C' && (
            <InviteCard
              plane={plane}
              uid={ready.uid}
              team={team}
              appCheckBlocked={appCheckBlocked}
              focusCreate={focusCreateInvite}
            />
          )}
        </div>
        {(state === '0' || state === 'A' || state === 'B') && <SandboxSection surface={surface} />}
        <AccountSection plane={plane} session={session} team={team} onSignedIn={signedIn} />
      </main>
    </>
  );
}
