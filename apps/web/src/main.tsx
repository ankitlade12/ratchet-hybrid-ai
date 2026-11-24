// The tokens first, on every route (UI-SPEC §6), then the shared surfaces.
import './styles/tokens.css';
import './styles/app.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ErrorBoundary, LocationProvider, lazy, Route, Router } from 'preact-iso';
import { ACTION_VARIANT } from './brand/action.ts';
import { useServiceWorkerUpdates } from './platform/sw-update.ts';
import { ChunkFailed } from './routes/chunk-failed.tsx';
import { Home } from './routes/home.tsx';
import { LiveRegions } from './workspace/live-regions.tsx';
import { StatusStrip, type StripPage } from './workspace/status-strip.tsx';
import { onDeviceItem } from './workspace/strip-items.ts';

// Lazy, so Firebase and the router stay out of the entry chunk that every page loads; the
// post-build graph check proves it. preact-iso caches the load promise and never retries a rejected
// one, which would leave a blank route, so a chunk that fails to load renders ChunkFailed instead
// (UI-SPEC E12).
const Diagnostics = lazy(() =>
  import('./routes/diagnostics.tsx')
    .then((m) => ({ default: m.Diagnostics }))
    .catch(() => ({ default: ChunkFailed })),
);
const Workspace = lazy(() =>
  import('./workspace/workspace.tsx')
    .then((m) => ({ default: m.default }))
    .catch(() => ({ default: ChunkFailed })),
);
const Settings = lazy(() =>
  import('./settings/settings.tsx')
    .then((m) => ({ default: m.Settings }))
    .catch(() => ({ default: ChunkFailed })),
);
// Plan 04-01 (D-35): the dashboard is its own lazy chunk, never loaded on / and never with the
// Workspace's first paint; Firestore arrives only after it, through the team plane.
const Dashboard = lazy(() =>
  import('./dashboard/dashboard.tsx')
    .then((m) => ({ default: m.Dashboard }))
    .catch(() => ({ default: ChunkFailed })),
);
// Plan 04-03 (D-35): the Team page is its own lazy chunk too, with the sign-in, the team and its
// invites; Firebase Auth and Firestore come only through the team plane, after it renders.
const TeamPage = lazy(() =>
  import('./team/team-page.tsx')
    .then((m) => ({ default: m.TeamPage }))
    .catch(() => ({ default: ChunkFailed })),
);

// UI-SPEC §7's app-shell skeleton: what /app and /app/settings show while their chunk loads: the
// strip with the lockup and "Checking on-device AI…" over one card of skeleton lines. No spinner,
// and nothing here imports Firebase or the router.
function AppShellSkeleton({ page }: { page: StripPage }) {
  const surface = new URLSearchParams(location.search).get('surface') === 'panel' ? 'panel' : 'tab';
  return (
    <>
      <StatusStrip
        items={[onDeviceItem({ availability: 'checking', paused: false }, surface)]}
        page={page}
        surface={surface}
        interactive={false}
      />
      <main class="workspace" aria-busy="true">
        <div class="card" aria-hidden="true">
          <span class="skeleton-line" />
          <span class="skeleton-line" />
          <span class="skeleton-line" />
        </div>
      </main>
    </>
  );
}

type ShellChunk = typeof Workspace | typeof Settings | typeof Dashboard | typeof TeamPage;
// The chunks this page has loaded: moving between the Workspace and Settings shows no skeleton.
const loadedChunks = new WeakSet<ShellChunk>();

// A route behind the app shell: its title (UI-SPEC §6), the skeleton until its chunk has loaded,
// then the route (or ChunkFailed).
function ShellRoute({
  chunk: Chunk,
  page,
  title,
}: {
  chunk: ShellChunk;
  page: StripPage;
  title: string;
}) {
  const [loaded, setLoaded] = useState(() => loadedChunks.has(Chunk));
  useEffect(() => {
    document.title = title;
  }, [title]);
  useEffect(() => {
    let live = true;
    void Chunk.preload().then(() => {
      loadedChunks.add(Chunk);
      if (live) setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [Chunk]);
  return loaded ? <Chunk /> : <AppShellSkeleton page={page} />;
}

function AppRoute() {
  return <ShellRoute chunk={Workspace} page="workspace" title="Ratchet" />;
}

function SettingsRoute() {
  return <ShellRoute chunk={Settings} page="settings" title="Settings · Ratchet" />;
}

function DashboardRoute() {
  return <ShellRoute chunk={Dashboard} page="dashboard" title="Dashboard · Ratchet" />;
}

function TeamRoute() {
  return <ShellRoute chunk={TeamPage} page="team" title="Team · Ratchet" />;
}

// Route-change focus (UI-SPEC §7.2): the router reports the route it opened with, then each in-app
// navigation. From the second on, the page marks the document, and a route that opens after it
// moves focus to its h1 (a full page load leaves focus where the browser puts it).
let routeChanges = 0;
function routeChanged(): void {
  routeChanges += 1;
  if (routeChanges > 1) document.documentElement.dataset.navigated = 'true';
}

function App() {
  // A waiting update reaches the strip's "Update ready" and its notice; nothing reloads without a
  // click on "Reload Ratchet" (APP-01, D-25).
  useServiceWorkerUpdates();
  return (
    <LocationProvider>
      {/* Both live regions exist from load on every route (UI-SPEC §15.4). */}
      <LiveRegions />
      <ErrorBoundary>
        <Router onRouteChange={routeChanged}>
          <Route path="/" component={Home} />
          <Route path="/app" component={AppRoute} />
          <Route path="/app/settings" component={SettingsRoute} />
          <Route path="/app/dashboard" component={DashboardRoute} />
          <Route path="/app/team" component={TeamRoute} />
          <Route path="/diagnostics" component={Diagnostics} />
          <Route default component={Home} />
        </Router>
      </ErrorBoundary>
    </LocationProvider>
  );
}

// The primary action's fill, before the first render (finish review W3; brand/action.ts).
document.documentElement.dataset.action = ACTION_VARIANT;

const root = document.getElementById('app');
if (root) render(<App />, root);
