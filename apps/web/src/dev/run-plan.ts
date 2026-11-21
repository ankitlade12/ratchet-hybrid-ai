import {
  type CapturedError,
  cleanTicket,
  cloudTriageRequest,
  cueCheckRequest,
  cueFires,
  type EffectivePolicy,
  type FieldGroup,
  type Hasher,
  type LabTicket,
  mulberry32,
  type PolicyName,
  ticketText,
  versionKey,
} from '@ratchet/router';
import { redactError } from './recording-tee.ts';

export const RUN_ORDER = [
  'stream',
  'cloud',
  'frozen',
  'zeroshot',
  'shuffled',
  'stream-repeat',
  'inattentive',
] as const;
export type RunName = (typeof RUN_ORDER)[number] | 'smoke' | 'smoke-cloud';
export const SHUFFLE_SEED = 20261117;
export const LAB_SEED = 20261116;
type RunSpec = {
  policy: PolicyName;
  order: 'stream' | 'shuffled' | 'frozen' | 'all' | 'smoke';
  device: 'live' | 'none';
  cloud: 'off' | 'live' | 'recorded';
};
export function runSpec(name: RunName): RunSpec {
  switch (name) {
    case 'cloud':
      return { policy: 'always-cloud', order: 'all', device: 'none', cloud: 'live' };
    case 'smoke-cloud':
      return { policy: 'always-cloud', order: 'smoke', device: 'none', cloud: 'live' };
    case 'smoke':
      return { policy: 'ratchet', order: 'smoke', device: 'live', cloud: 'off' };
    case 'inattentive':
      return { policy: 'inattentive', order: 'stream', device: 'live', cloud: 'recorded' };
    case 'frozen':
      return { policy: 'ratchet', order: 'frozen', device: 'live', cloud: 'off' };
    case 'zeroshot':
      return { policy: 'firebase-default', order: 'stream', device: 'live', cloud: 'off' };
    case 'shuffled':
      return { policy: 'ratchet', order: 'shuffled', device: 'live', cloud: 'off' };
    case 'stream':
    case 'stream-repeat':
      return { policy: 'ratchet', order: 'stream', device: 'live', cloud: 'off' };
  }
}
export function shuffleIds<T>(ids: readonly T[], seed = SHUFFLE_SEED): T[] {
  const result = [...ids];
  const rng = mulberry32(seed);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [result[i], result[j]] = [result[j] as T, result[i] as T];
  }
  return result;
}
export type ProgressState = { complete: boolean; stopped: string | null };
export function nextRun(
  progress: Partial<Record<RunName, ProgressState>>,
  runs: readonly RunName[] = RUN_ORDER,
): RunName | null {
  return (
    runs.find(
      (name) =>
        !progress[name]?.complete &&
        !progress[name]?.stopped &&
        !(runSpec(name).cloud === 'recorded' && progress.cloud?.stopped),
    ) ?? null
  );
}
export function failureStop(error: unknown): string {
  const value = error !== null && typeof error === 'object' ? error : {};
  const name = 'name' in value && typeof value.name === 'string' ? value.name : 'Error';
  const message =
    'message' in value && typeof value.message === 'string' ? value.message : String(error);
  return `error ${redactError(name)}: ${redactError(message).slice(0, 200)}`;
}
export function stuckStop(
  starts: { at: string; done: number }[],
  done: number,
  total: number,
): string | null {
  return starts.length >= 2 && starts.slice(-2).every((start) => start.done === done)
    ? `no progress after 3 starts at ${done}/${total}`
    : null;
}
export type PromptsLock = {
  version: string;
  frozenAt: string;
  groups: Record<FieldGroup, { version: string; parts: Record<string, string>; hash: string }>;
  constants: Record<string, unknown>;
  lockHash: string;
};
export function lockVersions(
  lock: PromptsLock | null,
  env: { teacherModelId: string; chromeMajor: string; browserBrand: string },
) {
  if (lock !== null && (typeof lock.version !== 'string' || !lock.version))
    throw new Error('prompts-lock.version is missing');
  const keys = {} as Record<FieldGroup, string>;
  for (const group of ['triage', 'urgency', 'draft'] as const) {
    const hash = lock === null ? 'unfrozen' : lock.groups?.[group]?.hash;
    if (
      typeof hash !== 'string' ||
      (lock !== null &&
        !/^[a-f0-9]{64}$/i.test(hash) &&
        !(group === 'draft' && hash === 'unfrozen'))
    ) {
      throw new Error(`prompts-lock.groups.${group}.hash is missing or malformed`);
    }
    keys[group] = versionKey(group, { ...env, groupHash: hash });
  }
  return { promptVersion: lock?.version ?? 'unfrozen', versionKeys: keys };
}
export function cloudRetryDelay(error: CapturedError, attempt: number): number | null {
  if (attempt < 1 || attempt > 3) return null;
  const transient =
    error.status === 429 ||
    (error.status !== undefined && error.status >= 500 && error.status < 600) ||
    (error.status === undefined &&
      (error.code === 'fetch-error' ||
        error.code === 'AI/fetch-error' ||
        error.code === 'ai/fetch-error' ||
        error.name === 'AbortError' ||
        error.name === 'TimeoutError'));
  return transient ? 2000 * 2 ** (attempt - 1) : null;
}
type TicketText = Pick<LabTicket, 'id' | 'subject' | 'body'>;
export function cueTargets<T extends TicketText>(tickets: readonly T[]): T[] {
  return tickets.filter((ticket) => cueFires(cleanTicket(ticketText(ticket.subject, ticket.body))));
}
export function smokeIds(tickets: readonly TicketText[]): string[] {
  const first = ['R001', 'R002'];
  if (first.some((id) => !tickets.some((ticket) => ticket.id === id)))
    throw new Error('Smoke requires R001 and R002');
  const later = cueTargets(tickets).find((ticket) => !first.includes(ticket.id));
  if (!later) throw new Error('Smoke requires a later cue-firing ticket');
  return [...first, later.id];
}
export async function cloudRequestsFor(ticket: TicketText, policy: EffectivePolicy, hash: Hasher) {
  const cleaned = cleanTicket(ticketText(ticket.subject, ticket.body));
  const requests = [await cloudTriageRequest(ticket.id, cleaned, policy, hash)];
  if (cueFires(cleaned)) requests.push(await cueCheckRequest(ticket.id, cleaned, policy, hash));
  return requests;
}

// Capacity one smooths the 80/minute bucket: even concurrent workers and retries cannot burst.
export function cloudBucket(
  now: () => number,
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
) {
  let next = 0;
  return async (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) throw signal.reason;
    const at = Math.max(now(), next);
    next = at + 60000 / 80;
    await sleep(Math.max(0, at - now()), signal);
    if (signal?.aborted) throw signal.reason;
  };
}
