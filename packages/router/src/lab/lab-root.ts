// RED stub (plan 02-08): the contract only.
import type { EventSink, TicketEvent } from '../events.ts';
import type { FieldGroup, ModelAdapter, RecordingRecord, Rng, RouterConfig } from '../ports.ts';
import type { Agent, LabTicket } from './agents.ts';
import type { VirtualClock } from './virtual-clock.ts';

export const AGENT_THINK_MS = 6000;

export type LabRecords = {
  device: ReadonlyMap<string, RecordingRecord>;
  cloud: ReadonlyMap<string, RecordingRecord>;
};

export type LabRunOptions = {
  tickets: readonly LabTicket[];
  config: RouterConfig;
  agent: Agent;
  records: LabRecords;
  seed: number;
  versionKeys: Record<FieldGroup, string>;
  makeAdapter?: (clock: VirtualClock, recorded: ModelAdapter) => ModelAdapter;
};

export type LabRun = { run(sink?: EventSink): Promise<TicketEvent[]> };

export function createLabRun(_options: LabRunOptions): LabRun {
  return { run: async () => [] };
}

export function mulberry32(_seed: number): Rng {
  return { next: () => 0 };
}
