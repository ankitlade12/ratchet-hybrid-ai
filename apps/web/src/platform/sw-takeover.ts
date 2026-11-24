// The update for a page no service worker controls (APP-01, D-25). After a hard reload, say, a page
// runs the build it fetched from the network, and the new worker's takeover never reaches it:
// workbox-window marks `controlling` as an update only for a page that was controlled when it
// registered, and with registerType 'prompt' a new worker claims no uncontrolled page. So its
// "Reload Ratchet" waited 10 s and said the update didn't load, though the worker had taken over
// (seen live on 2026-11-24). Such a page reloads itself once the waiting worker is active, or at
// once when none is waiting because another page already applied the update. No virtual-module
// import, so this runs in Node.

export type WorkerContainer = Pick<ServiceWorkerContainer, 'controller' | 'getRegistration'>;

// 'controlled': the takeover reaches this page as usual. 'reloaded': nothing was waiting, so the
// page reloaded. 'awaiting': the page reloads when the waiting worker it found becomes active.
export type UncontrolledReload = 'controlled' | 'reloaded' | 'awaiting';

export async function reloadUncontrolled(
  container: WorkerContainer | undefined,
  reload: () => void,
): Promise<UncontrolledReload> {
  if (container === undefined || container.controller !== null) return 'controlled';
  const waiting = (await container.getRegistration())?.waiting ?? null;
  if (waiting === null) {
    reload();
    return 'reloaded';
  }
  waiting.addEventListener('statechange', () => {
    if (waiting.state === 'activated') reload();
  });
  return 'awaiting';
}
