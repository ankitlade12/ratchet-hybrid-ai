// The Team page (/app/team; 04-UI-SPEC §12, the team brief's task-first chooser): the visitor's next
// task leads, never a profile. It boots the page's runtime and shell as Settings does, starts the
// team plane (the anonymous sandbox, D-01) and the metrics (whose pass runs before an identity
// change, D-03), and draws T1's states from the plane:
// - 0, no session yet: "Starting your sandbox…", then "Your sandbox" and "Your account";
// - A and B, the sandbox only (anonymous or Google): the chooser, then the sandbox and the account;
// - C, the lead of a real team: the team header and the invite, then the account;
// - D, an agent: the team header, then the account.
// ?join=<code> preselects Join with the code, ?task=create preselects Create; each leaves the URL
// once handled. In states C and D a ?join= code says why it can't be used here (D-13). The team's
// lists are live while the page is open (T7, T8); an agent leaves from the header (T9); signing out
// offers the bank clear (T11); T12, T13, E13, E15 and E21 come through the shared notice stack.
// In the side panel, sign-in is a link to a tab (D-04): ?signin=1 marks that tab, which says what
// to do, puts focus on the Google button and finishes the chosen task there; the panel announces
// the sign-in when it picks it up, or says "Signed in in another tab?" if it comes back without it.
// Names are inserted as text and wrap anywhere (§18.4).
import type { Ref } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { bankActions } from '../app/bank-actions.ts';
import { StorageUnavailable, startWorkspace } from '../app/live-root.ts';
import { pageShell, updateOpened } from '../app/page-shell.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { readShell } from '../app/shell-state.ts';
import { dismissTrustNotice, NOTICE_PREFIX, trustNotices } from '../app/trust-notices.ts';
import { startMetrics } from '../metrics/metrics-root.ts';
import { portCode } from '../platform/data-port.ts';
import { errorCode, reportFailure } from '../platform/errors.ts';
import { hasJudgeToken } from '../platform/judge-token.ts';
import { swUpdate } from '../platform/sw-update.ts';
import { InlineConfirm } from '../workspace/inline-confirm.tsx';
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
import { isInviteCode, normalizeInviteCode } from './invite-code.ts';
import { InvitesList } from './invites-list.tsx';
import { JoinTeam } from './join-team.tsx';
import { MembersList } from './members-list.tsx';
import type { SignOutResult } from './sign-out-dialog.tsx';
import {
  type CurrentTeam,
  type SessionState,
  startTeamPlane,
  type TeamPlane,
} from './team-plane.ts';
import { findInvite } from './team-service.ts';
import {
  actionFailed,
  alreadyIn,
  BANK_CLEARED,
  CODE_NOT_FOUND,
  CODE_SHAPE,
  DONE_CLOSE_TAB,
  inviteExpired,
  inviteToAnotherTeam,
  joined,
  LEAD_CANT_LEAVE,
  LEAVE_TEAM,
  leaveLabel,
  leaveQuestion,
  left,
  OPEN_DASHBOARD,
  PRIVACY_LINK,
  PRIVACY_NOTE,
  roleLine,
  SANDBOX_BODY,
  SANDBOX_TITLE,
  SANDBOX_WAITS_ONLINE,
  SIGN_IN_HERE,
  SIGNED_IN_CLOSE_TAB,
  SIGNED_OUT,
  STARTING_SANDBOX,
  STAY_IN_TEAM,
  signedInLine,
  TEAM_TITLE,
  TRY_AGAIN,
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

type Arrival = { join: string | null; task: string | null; signin: boolean };

function readArrival(): Arrival {
  const params = new URLSearchParams(location.search);
  return {
    join: params.get('join'),
    task: params.get('task'),
    signin: params.get('signin') === '1',
  };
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

export function privacyHref(surface: StripSurface): string {
  return surface === 'panel' ? '/app/privacy?surface=panel' : '/app/privacy';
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

// T9: an agent leaves through an inline confirm ("Stay in team" takes focus).
function LeaveTeam({
  plane,
  team,
  appCheckBlocked,
  onLeft,
}: {
  plane: TeamPlane;
  team: CurrentTeam;
  appCheckBlocked: boolean;
  onLeft(team: string): void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function leave(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await plane.leaveTeam();
      onLeft(team.name);
    } catch (error) {
      setFailed(portCode(error));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {confirming ? (
        <InlineConfirm
          question={leaveQuestion(team.name)}
          confirm={LEAVE_TEAM}
          keep={STAY_IN_TEAM}
          busy={busy}
          onConfirm={() => void leave()}
          onKeep={() => setConfirming(false)}
        />
      ) : (
        <div class="team-actions">
          <button
            type="button"
            class="button button-secondary team-name-text"
            onClick={() => setConfirming(true)}
          >
            {leaveLabel(team.name)}
          </button>
        </div>
      )}
      {failed !== null && (
        <div class="team-error" role="status">
          <p>
            {actionFailed({ kind: 'leave', team: team.name }, failed, {
              online: navigator.onLine,
              appCheckBlocked,
            })}
          </p>
          <button type="button" class="text-button" onClick={() => void leave()}>
            {TRY_AGAIN}
          </button>
        </div>
      )}
    </>
  );
}

function TeamHeader({
  plane,
  team,
  surface,
  titleRef,
  appCheckBlocked,
  onLeft,
}: {
  plane: TeamPlane;
  team: CurrentTeam;
  surface: StripSurface;
  titleRef: Ref<HTMLHeadingElement>;
  appCheckBlocked: boolean;
  onLeft(team: string): void;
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
      {team.role === 'lead' ? (
        <p class="team-line is-secondary">{LEAD_CANT_LEAVE}</p>
      ) : (
        <LeaveTeam plane={plane} team={team} appCheckBlocked={appCheckBlocked} onLeft={onLeft} />
      )}
    </section>
  );
}

// D-13 in states C and D: what a ?join= code opened by someone already in a real team says.
async function inviteHere(plane: TeamPlane, team: CurrentTeam, raw: string): Promise<string> {
  const code = normalizeInviteCode(raw);
  if (!isInviteCode(code)) return CODE_SHAPE;
  const now = Date.now();
  const found = await findInvite(await plane.data(), code, now);
  if (found.kind === 'not-found') return CODE_NOT_FOUND;
  if (found.kind === 'expired') return inviteExpired(found.expiresAt, now);
  return found.invite.teamId === team.teamId
    ? alreadyIn(team.name)
    : inviteToAnotherTeam(team.role, team.name);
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
  const [focusLegend, setFocusLegend] = useState(false);
  const legend = useRef<HTMLLegendElement>(null);
  // "{n} more notices" asked to show every re-proving notice (W18).
  const [allReproving, setAllReproving] = useState(false);
  // What a ?join= code says in states C and D (D-13), once looked up.
  const [joinHere, setJoinHere] = useState<string | null>(null);
  // The tab the panel opened (?signin=1, D-04): what it says once its work is done.
  const [tabDone, setTabDone] = useState<string | null>(null);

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
        pageShell.attachTeam(plane);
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

  // The team's lists, live while this page is open (T7, T8).
  useEffect(() => plane?.watchTeam(), [plane]);
  // A sign-in made in the tab the panel opened, picked up here: said once (T2, §16).
  useEffect(() => plane?.onPickup((user) => announce(signedInLine(user.displayName))), [plane]);
  const lists = plane?.teamState.value ?? null;

  // Joining moves focus to the team header's title, and leaving to the chooser's legend (§16).
  useEffect(() => {
    if (focusTeamTitle && state === 'D') {
      teamTitle.current?.focus();
      setFocusTeamTitle(false);
    }
    if (focusLegend && (state === 'A' || state === 'B')) {
      legend.current?.focus();
      setFocusLegend(false);
    }
  }, [focusTeamTitle, focusLegend, state]);

  // D-13: a ?join= code opened by someone already in a real team is looked up once and explained.
  const joinCheck = useRef(false);
  useEffect(() => {
    if (plane === null || team === null || arrival.join === null || joinCheck.current) return;
    if (state !== 'C' && state !== 'D') return;
    joinCheck.current = true;
    inviteHere(plane, team, arrival.join).then(
      (message) => {
        setJoinHere(message);
        dropParam('join');
      },
      (error: unknown) =>
        setJoinHere(
          actionFailed({ kind: 'join', team: 'the team' }, portCode(error), {
            online: navigator.onLine,
            appCheckBlocked,
          }),
        ),
    );
  }, [plane, team, state]);

  // E15: the team's own lists refused while the membership stands.
  const denied =
    lists !== null &&
    [lists.members, lists.invites].some(
      (list) => list.kind === 'failed' && list.code === 'permission-denied',
    );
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
      route: 'team',
      teamData: denied ? 'denied' : null,
    },
    null,
  );

  // A notice's one action, only ever from a click (§9.7).
  function runNoticeAction(notice: Notice): void {
    if (notice.action === 'update') void swUpdate.reload();
    else if (notice.action === 'reload') location.reload();
    else if (notice.action === 'expand') setAllReproving(true);
    else if (notice.action === 'retry') {
      void plane?.retrySignIn().catch((error: unknown) => reportFailure('team retry', error));
    } else if (
      notice.id === 'membership-lost' ||
      notice.id === 'account-switched' ||
      notice.id === 'signed-in-elsewhere'
    ) {
      plane?.dismissNotice(notice.id);
    } else if (notice.id.startsWith(NOTICE_PREFIX) && runtime !== null) {
      void dismissTrustNotice(runtime.db, notice.id).catch((error: unknown) =>
        reportFailure('notice dismissal', error),
      );
    }
  }

  // T11: the bank clear first when asked (its failure keeps everyone signed in), then the plane's
  // sign-out and the fresh sandbox.
  async function signOut(clearBank: boolean): Promise<SignOutResult> {
    if (plane === null || runtime === null) return { failed: 'unavailable' };
    let bankFailed = false;
    try {
      await plane.signOut({
        clearBank: clearBank
          ? async () => {
              const outcome = await bankActions(runtime).clear();
              if (outcome.kind === 'failed') {
                bankFailed = true;
                throw new Error('bank-clear-failed');
              }
            }
          : undefined,
      });
      return 'signed-out';
    } catch (error) {
      return bankFailed ? 'bank-failed' : { failed: portCode(error) };
    }
  }

  async function bankSize(): Promise<number | null> {
    if (runtime === null) return null;
    try {
      return await runtime.db.count('examples');
    } catch (error) {
      reportFailure('example bank count', error);
      return null;
    }
  }

  function signedIn(result: GoogleSignIn): void {
    setFirstName(result.firstName);
    if (!arrival.signin) return;
    dropParam('signin');
    // The tab finishes the task it was opened for; with none, signing in was the task.
    if (task === null) setTabDone(SIGNED_IN_CLOSE_TAB);
  }

  function say(message: string): void {
    setStatus(message);
    announce(message);
  }

  const chooser = plane !== null && ready !== null && (state === 'A' || state === 'B') && (
    <Chooser
      task={task}
      legendRef={legend}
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
          surface={surface}
          focusSignIn={arrival.signin}
          onCreated={(created) => {
            dropParam('task');
            setTask(null);
            say(teamReady(created.name));
            if (arrival.signin) setTabDone(DONE_CLOSE_TAB);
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
          surface={surface}
          focusSignIn={arrival.signin}
          onJoined={(teamName) => {
            dropParam('join');
            setTask(null);
            setCode('');
            say(joined(teamName));
            if (arrival.signin) setTabDone(DONE_CLOSE_TAB);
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
          {arrival.signin && ready?.isAnonymous === true && (
            <div class="notice notice-neutral" role="status">
              <p>{SIGN_IN_HERE}</p>
            </div>
          )}
          {status !== null && <p class="team-status">{status}</p>}
          {tabDone !== null && <p class="team-status">{tabDone}</p>}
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
          {joinHere !== null && (state === 'C' || state === 'D') && (
            <div class="notice notice-neutral" role="status">
              <p class="team-name-text">{joinHere}</p>
            </div>
          )}
          {chooser}
          {plane !== null && team !== null && (state === 'C' || state === 'D') && (
            <TeamHeader
              plane={plane}
              team={team}
              surface={surface}
              titleRef={teamTitle}
              appCheckBlocked={appCheckBlocked}
              onLeft={(name) => {
                say(left(name));
                setTask(null);
                setFocusLegend(true);
              }}
            />
          )}
          {plane !== null && ready !== null && team !== null && lists !== null && state === 'C' && (
            <InviteCard
              plane={plane}
              uid={ready.uid}
              team={team}
              invites={lists.invites}
              appCheckBlocked={appCheckBlocked}
              focusCreate={focusCreateInvite}
            />
          )}
        </div>
        {plane !== null &&
          ready !== null &&
          team !== null &&
          lists !== null &&
          (state === 'C' || state === 'D') && (
            <MembersList
              plane={plane}
              team={team}
              uid={ready.uid}
              members={lists.members}
              invites={lists.invites}
              appCheckBlocked={appCheckBlocked}
            />
          )}
        {plane !== null && lists !== null && state === 'C' && (
          <InvitesList plane={plane} invites={lists.invites} appCheckBlocked={appCheckBlocked} />
        )}
        {(state === '0' || state === 'A' || state === 'B') && <SandboxSection surface={surface} />}
        <AccountSection
          plane={plane}
          session={session}
          team={team}
          surface={surface}
          focusSignIn={arrival.signin && task === null}
          appCheckBlocked={appCheckBlocked}
          onSignedIn={signedIn}
          onSignOut={signOut}
          bankSize={bankSize}
          onSignedOut={(bankCleared) => {
            setTask(null);
            say(bankCleared ? `${SIGNED_OUT} ${BANK_CLEARED}` : SIGNED_OUT);
            title.current?.focus();
          }}
        />
        {/* The page's last line: what its data holds, and the way to the privacy page (04-06 sweep). */}
        <p class="team-line is-secondary team-foot">
          {PRIVACY_NOTE}{' '}
          <a class="text-button" href={privacyHref(surface)}>
            {PRIVACY_LINK}
          </a>
        </p>
      </main>
    </>
  );
}
