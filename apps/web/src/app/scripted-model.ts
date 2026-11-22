// RED stub (plan 03-02 Task 3): the scripted adapter arrives in GREEN.
import type { Availability, CapturedError, ModelAdapter, TaskKey, Tier } from '@ratchet/router';

export const SCRIPTED_MARKER = '';

export type ScriptedCall = {
  task: TaskKey;
  tier: Tier;
  match?: string;
  text: string;
  chunks?: number;
  delayMs?: number;
  firstDelayMs?: number;
  error?: CapturedError;
  finishReason?: string;
};
export type RatchetScript = { availability: Availability; calls: ScriptedCall[] };

export function createScriptedAdapter(_script: RatchetScript): ModelAdapter {
  return {
    kind: 'recorded',
    availability: async () => 'unavailable',
    generate: async () => ({
      text: '',
      source: 'in_cloud',
      latencyMs: 0,
      firstTextMs: null,
      finishReason: null,
      usage: null,
    }),
  };
}
