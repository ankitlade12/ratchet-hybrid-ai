// The tokens first, on every route (UI-SPEC §6), then the shared surfaces.
import './styles/tokens.css';
import './styles/app.css';
import { useRegisterSW } from 'virtual:pwa-register/preact';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ErrorBoundary, LocationProvider, lazy, Route, Router } from 'preact-iso';
import { ChunkFailed } from './routes/chunk-failed.tsx';
import { Home } from './routes/home.tsx';
import { LiveRegions } from './workspace/live-regions.tsx';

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

// UI-SPEC §7's app-shell skeleton: what /app shows while its chunk loads. No spinner, and nothing
// here imports Firebase or the router.
function AppShellSkeleton() {
  return (
    <main class="workspace" aria-busy="true">
      <p class="status-line">Checking on-device AI…</p>
      <div class="card" aria-hidden="true">
        <span class="skeleton-line" />
        <span class="skeleton-line" />
        <span class="skeleton-line" />
      </div>
    </main>
  );
}

// The skeleton until the Workspace chunk has loaded, then the Workspace (or ChunkFailed).
function AppRoute() {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    void Workspace.preload().then(() => {
      if (live) setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, []);
  return loaded ? <Workspace /> : <AppShellSkeleton />;
}

function App() {
  // With injectRegister: null nothing else registers the service worker.
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  const [updateError, setUpdateError] = useState(false);

  async function reload() {
    setUpdateError(false);
    try {
      await updateServiceWorker(true);
    } catch {
      setUpdateError(true);
    }
  }
  return (
    <LocationProvider>
      {/* Both live regions exist from load on every route (UI-SPEC §15.4). */}
      <LiveRegions />
      {needRefresh && (
        <div role="status">
          <p>
            {updateError
              ? 'The update could not load. Try reloading again.'
              : 'A new version of Ratchet is ready. Reload when you are finished with this ticket.'}{' '}
            <button type="button" onClick={() => void reload()}>
              Reload
            </button>
          </p>
        </div>
      )}
      <ErrorBoundary>
        <Router>
          <Route path="/" component={Home} />
          <Route path="/app" component={AppRoute} />
          <Route path="/diagnostics" component={Diagnostics} />
          <Route default component={Home} />
        </Router>
      </ErrorBoundary>
    </LocationProvider>
  );
}

const root = document.getElementById('app');
if (root) render(<App />, root);
