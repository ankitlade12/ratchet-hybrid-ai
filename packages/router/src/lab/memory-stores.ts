// RED stub (plan 02-08): the contract only.
import type { ExampleStore, Retriever, TicketStore } from '../ports.ts';

export type MemoryExampleStore = ExampleStore & { retriever(): Retriever };

export function createMemoryExampleStore(): MemoryExampleStore {
  return {
    all: async () => [],
    size: async () => 0,
    byTicketId: async () => undefined,
    upsert: async () => undefined,
    recordUse: async () => [],
    retriever: () => ({ topK: () => [] }),
  };
}

export function createMemoryTicketStore(): TicketStore {
  return {
    appendSend: async () => {},
    sends: async () => [],
  };
}
