// The lab clock's macrotask turn (plan 05-01, D-08): one turn of the event loop, after the microtasks
// of everything that just happened. The virtual clock waits on one between every step of virtual time.
//
// Chrome clamps a chain of nested zero-delay timers to 4 ms, so the default turn, a setTimeout of 0,
// would cost a browser replay about a minute per pair. A MessageChannel turn is not a timer and is
// never clamped: it gives the same event streams, byte for byte, in about a second. The default
// stays setTimeout(0), so every Node replay, the golden digest and every committed report is
// unchanged unless a caller opts in. Pure: MessageChannel exists in Chrome, in Workers and in Node.
export type Macrotask = () => Promise<void>;

// One macrotask, in Node and in Chrome: the microtasks of everything that just happened run first.
export const timeoutTurn: Macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// A MessageChannel turn. One channel and a first-in first-out list of resolvers: a turn posts one
// message and resolves when its message arrives, in order. An open port keeps Node alive, so the
// caller closes the turn after the last replay (research Pitfall 1).
export function createChannelTurn(): { turn: Macrotask; close(): void } {
  const channel = new MessageChannel();
  const waiting: (() => void)[] = [];
  channel.port1.onmessage = () => waiting.shift()?.();
  return {
    turn: () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        channel.port2.postMessage(null);
      }),
    close: () => {
      channel.port1.close();
      channel.port2.close();
    },
  };
}
