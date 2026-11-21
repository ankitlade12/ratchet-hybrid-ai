import type { Availability, ModelAdapter } from '@ratchet/router';
import type { AI, GenerativeModel, HybridParams } from 'firebase/ai';

export const NANO_LOCK = 'ratchet:nano';
export type LanguageModelLike = {
  availability(options?: LanguageModelCreateOptions): Promise<Availability>;
};
export type LiveModelDeps = {
  ai: AI;
  modelFactory?: (ai: AI, params: HybridParams) => Pick<GenerativeModel, 'generateContentStream'>;
  languageModel?: () => LanguageModelLike | undefined;
  locks?: {
    request<T>(name: string, options: { mode: 'exclusive' }, callback: () => Promise<T>): Promise<T>;
  };
  now?: () => number;
};

export function createLiveModelAdapter(_deps: LiveModelDeps): ModelAdapter {
  return {
    kind: 'live',
    async availability() { return 'available'; },
    async generate() {
      return { text: '', source: 'on_device', latencyMs: 0, firstTextMs: null, finishReason: null, usage: null };
    },
  };
}
