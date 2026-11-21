// Stops the night and reports each run (plan 02-17). Contract stub.
export type RecordedProcess = { pid: number; match: string };
export type RunProgress = {
  done: number;
  total: number;
  complete: boolean;
  stopped: string | null;
};

export function isRecordedProcess(_entry: RecordedProcess, _command: string): boolean {
  return true;
}

export function runStatusLine(_run: string, _progress: RunProgress | null): string {
  return '';
}
