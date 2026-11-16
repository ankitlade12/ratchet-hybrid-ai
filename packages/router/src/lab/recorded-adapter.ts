// RED stub (plan 02-08): the contract only.
import type { ModelAdapter, RecordingRecord, Tier } from '../ports.ts';
import type { VirtualClock } from './virtual-clock.ts';

export class RecordingMiss extends Error {
  readonly key: string;
  readonly tier: Tier;
  readonly ticketId: string;

  constructor(key: string, tier: Tier, ticketId: string) {
    super(`no ${tier} recording for key ${key} (ticket ${ticketId})`);
    this.name = 'RecordingMiss';
    this.key = key;
    this.tier = tier;
    this.ticketId = ticketId;
  }
}

export type RecordedAdapterOptions = {
  device: ReadonlyMap<string, RecordingRecord>;
  cloud: ReadonlyMap<string, RecordingRecord>;
  clock: Pick<VirtualClock, 'now' | 'sleep' | 'hold'>;
};

export function createRecordedAdapter(_options: RecordedAdapterOptions): ModelAdapter {
  return {
    kind: 'recorded',
    availability: async () => 'available',
    generate: async () => {
      throw new Error('createRecordedAdapter: not implemented');
    },
  };
}
