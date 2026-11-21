import {
  createMemoryExampleStore,
  createMemoryTicketStore,
  createMemoryTrustStore,
  createRealClock,
  createRouter,
  createSyncJobQueue,
  LAB_POLICY,
  type LabTicket,
  type ModelAdapter,
  mulberry32,
  POLICIES,
  sha256Hex,
  type TicketEvent,
  ticketText,
} from '@ratchet/router';

export type CheckResult = {
  at: string;
  pass: boolean;
  failures: string[];
  events: TicketEvent[];
  measurements?: { deviceSettledAt?: Record<string, number>; requestStartedAt?: number[] };
};
type Input = {
  tickets: LabTicket[];
  live: ModelAdapter;
  write: (name: string, result: CheckResult) => Promise<void>;
};

export async function loadLiveCheckTickets(): Promise<LabTicket[]> {
  const response = await fetch('/dev-api/fixture?name=spike-tickets');
  if (!response.ok) throw new Error('Live check fixture unavailable');
  const data = (await response.json()) as { tickets: LabTicket[] };
  // Short dev tickets with valid Nano answers in the spike. No release-set selection or tuning.
  return ['T045', 'T004'].map((id) => {
    const ticket = data.tickets.find((ticket) => ticket.id === id);
    if (!ticket) throw new Error('Live check ticket missing');
    return ticket;
  });
}

function setup(live: ModelAdapter) {
  const clock = createRealClock();
  const examples = createMemoryExampleStore();
  const events: TicketEvent[] = [];
  const settled = new Map<string, number>();
  const router = createRouter({
    adapter: {
      kind: 'live',
      availability: () => live.availability(),
      async generate(request, io) {
        try {
          return await live.generate(request, io);
        } finally {
          if (request.tier === 'device') settled.set(request.ticketId, clock.now());
        }
      },
    },
    examples,
    retriever: examples.retriever(),
    tickets: createMemoryTicketStore(),
    trust: createMemoryTrustStore({ window: LAB_POLICY.window }),
    jobs: createSyncJobQueue(),
    config: POLICIES.ratchet.config,
    policy: { snapshot: () => LAB_POLICY },
    clock,
    rng: mulberry32(20261116),
    hash: sha256Hex,
    versionKeys: { triage: 'live-check', urgency: 'live-check', draft: 'live-check' },
  });
  return {
    clock,
    events,
    settled,
    router,
    triage: (ticket: LabTicket) =>
      router.triage(
        {
          ticketId: ticket.id,
          text: ticketText(ticket.subject, ticket.body),
          localOnly: false,
          online: true,
        },
        (event) => events.push(event),
      ),
  };
}
function result(events: TicketEvent[], failures: string[]): CheckResult {
  if (events.some((event) => event.type === 'error.bug')) failures.push('router emitted error.bug');
  return { at: new Date().toISOString(), pass: failures.length === 0, failures, events };
}

export function overlapFailures(
  events: TicketEvent[],
  ids: string[],
  settled: ReadonlyMap<string, number>,
): string[] {
  const failures: string[] = [];
  const starts = events.filter((event) => event.type === 'device.started');
  if (
    ids.length !== 2 ||
    ids.some((id) => starts.filter((event) => event.ticketId === id).length !== 1)
  )
    failures.push('expected one device.started per ticket');
  const first = starts[0];
  const second = starts[1];
  if (
    !first ||
    !second ||
    !settled.has(first.ticketId) ||
    second.at < (settled.get(first.ticketId) ?? Infinity)
  )
    failures.push('second device start preceded first settlement');
  if (events.some((event) => event.type === 'device.unavailable'))
    failures.push('device unavailable during overlap');
  for (const id of ids) {
    const send = events.find(
      (event) => event.ticketId === id && event.type === 'cloud.send' && event.kind === 'triage',
    );
    const done = events.find(
      (event) => event.ticketId === id && event.type === 'cloud.done' && event.kind === 'triage',
    );
    if (!send || !done || send.at > done.at) failures.push('cloud send/done order not proven');
  }
  return failures;
}

export async function runOverlapCheck(input: Input): Promise<CheckResult> {
  const s = setup(input.live);
  const tickets = input.tickets.slice(0, 2);
  let failures: string[];
  try {
    if (tickets.length !== 2) throw new Error('tickets');
    await Promise.all(tickets.map(s.triage));
    await s.router.laneIdle();
    failures = overlapFailures(
      s.events,
      tickets.map((ticket) => ticket.id),
      s.settled,
    );
  } catch {
    failures = ['live overlap could not finish'];
  }
  const check = result(s.events, failures);
  check.measurements = { deviceSettledAt: Object.fromEntries(s.settled) };
  await input.write('overlap', check);
  return check;
}

// The wrapper lives only in this dev page. Abort during the hold never sends the request.
export function delayedAiFetch(
  original: typeof fetch,
  started: number[],
  clock = createRealClock(),
): typeof fetch {
  return async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      globalThis.location?.href ?? 'http://localhost:5173/',
    );
    if (url.hostname === 'firebasevertexai.googleapis.com') {
      started.push(clock.now());
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      await clock.sleep(9000, signal ?? undefined);
    }
    return original(input, init);
  };
}

export async function runDeadlineCheck(input: Input): Promise<CheckResult> {
  const s = setup(input.live);
  const started: number[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = delayedAiFetch(original, started, s.clock);
  const failures: string[] = [];
  try {
    const ticket = input.tickets[0];
    if (!ticket) throw new Error('ticket');
    const answer = await s.triage(ticket);
    await s.router.laneIdle();
    if (!s.events.some((event) => event.type === 'cloud.timeout'))
      failures.push('cloud.timeout missing');
    if (answer.source !== 'on_device' || answer.verified || !answer.answer)
      failures.push('valid unverified device fallback missing');
    const send = s.events.find((event) => event.type === 'cloud.send');
    if (!send || started.length === 0 || !(send.at < (started[0] ?? 0)))
      failures.push('send did not precede fetch start');
  } catch {
    failures.push('live deadline could not finish');
  } finally {
    globalThis.fetch = original;
  }
  const check = result(s.events, failures);
  check.measurements = { requestStartedAt: started };
  await input.write('deadline', check);
  return check;
}
