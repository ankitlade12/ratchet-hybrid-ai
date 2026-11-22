import { useRegisterSW } from 'virtual:pwa-register/preact';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { ErrorBoundary, LocationProvider, lazy, Route, Router } from 'preact-iso';
import { ChunkFailed } from './routes/chunk-failed.tsx';
import { Home } from './routes/home.tsx';

// Lazy, so Firebase stays out of the entry chunk that every page loads; the post-build graph check
// proves it. preact-iso caches the load promise and never retries a rejected one, which would leave
// a blank route, so a chunk that fails to load renders ChunkFailed instead (UI-SPEC E12).
const Diagnostics = lazy(() =>
  import('./routes/diagnostics.tsx')
    .then((m) => ({ default: m.Diagnostics }))
    .catch(() => ({ default: ChunkFailed })),
);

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
          <Route path="/diagnostics" component={Diagnostics} />
          <Route default component={Home} />
        </Router>
      </ErrorBoundary>
    </LocationProvider>
  );
}

const root = document.getElementById('app');
if (root) render(<App />, root);
