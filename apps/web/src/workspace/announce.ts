// RED stub (plan 03-02 Task 2): the announcer arrives in GREEN.
export type Announcer = {
  say(message: string): void;
  readonly text: string;
  onChange(listener: (text: string) => void): () => void;
};
export function createAnnouncer(_clock: {
  schedule(run: () => void, ms: number): unknown;
  now(): number;
}): Announcer {
  return { say() {}, text: '', onChange: () => () => {} };
}
