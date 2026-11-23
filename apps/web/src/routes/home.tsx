// The front door's route (D-36; UI-SPEC §6, §7, §24): `/` and every unknown path render the
// landing and title the page. It sits in the entry chunk that every page loads, so it and all it
// imports stay Firebase-free; the build's graph check fails otherwise.
import { useEffect } from 'preact/hooks';
import { Landing } from '../landing/landing.tsx';

export const HOME_TITLE = 'Ratchet: triage and draft support replies in seconds';

export function Home() {
  useEffect(() => {
    document.title = HOME_TITLE;
  }, []);
  return <Landing />;
}
