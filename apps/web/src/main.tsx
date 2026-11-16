import { useRegisterSW } from 'virtual:pwa-register/preact';
import { render } from 'preact';
import { LocationProvider, Route, Router } from 'preact-iso';
import { Diagnostics } from './routes/diagnostics.tsx';
import { Home } from './routes/home.tsx';

function App() {
  // With injectRegister: null nothing else registers the service worker.
  useRegisterSW();
  return (
    <LocationProvider>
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
