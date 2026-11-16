import { HOSTED_ORIGIN, parse } from '@ratchet/bridge';

// The side panel page: it frames the hosted app and waits for the app's ready message.
const READY_TIMEOUT_MS = 45_000;

const frame = document.querySelector<HTMLIFrameElement>('iframe#app');
const note = document.getElementById('note');

window.addEventListener('message', (event) => {
  // Only the hosted origin, and only this panel's own iframe.
  const ready = parse(event, {
    origin: HOSTED_ORIGIN,
    source: frame?.contentWindow,
    types: ['ratchet/ready'],
  });
  if (ready !== null) document.documentElement.dataset.app = 'ready';
});

setTimeout(() => {
  if (document.documentElement.dataset.app === 'ready' || note === null) return;
  note.textContent = 'The hosted app did not report ready';
  note.hidden = false;
}, READY_TIMEOUT_MS);
