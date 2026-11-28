// RED stub (plan 05-04 Task 3): replaced by the real gate in the GREEN step.
export const APPROVAL_FILE = 'lab-pack.approval.json';
export type Approval = {
  format: string;
  version: number;
  approvedAt: string;
  decision: string;
  manifestSha256: string;
  files: { path: string; sha256: string }[];
};
export function approvalFor(
  _dist: string,
  options: { ignore: readonly string[]; approvedAt: string },
): Approval {
  return {
    format: '',
    version: 0,
    approvedAt: options.approvedAt,
    decision: '',
    manifestSha256: '',
    files: [],
  };
}
export function checkLabPack(_input: {
  dist: string;
  ignore: readonly string[];
  approval: unknown;
  privateHashes: ReadonlySet<string>;
}): { ok: boolean; lines: string[] } {
  return { ok: true, lines: [] };
}
export function privateHashesOf(_paths: { datasets: string; digests: string }): Set<string> {
  return new Set();
}
export function writeApproval(
  _dist: string,
  _out: string,
  _options: { ignore: readonly string[]; approvedAt: string },
): void {}
