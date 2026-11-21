import { useRegisterSW } from 'virtual:pwa-register/preact';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { LocationProvider, Route, Router } from 'preact-iso';
import { Diagnostics } from './routes/diagnostics.tsx';
import { Home } from './routes/home.tsx';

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
      <Router>
        <Route path="/" component={Home} />
        <Route path="/diagnostics" component={Diagnostics} />
        <Route default component={Home} />
      </Router>
    </LocationProvider>
  );
}

const root = document.getElementById('app');
if (root) render(<App />, root);
