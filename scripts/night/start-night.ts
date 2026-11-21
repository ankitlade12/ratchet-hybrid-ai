// The night's preflight, lock test and start (plan 02-17, D-42, D-44). Contract stub.
export type Porcelain = { clean: boolean; paths: string[] };
export type PreflightResults = {
  tree: Porcelain;
  lockCheck: boolean;
  release: boolean;
  smokeReplay: boolean;
  portFree: boolean;
};

export function parsePorcelain(_text: string): Porcelain {
  return { clean: false, paths: [] };
}

export function preflightVerdict(_results: PreflightResults): { ok: boolean; failed: string[] } {
  return { ok: false, failed: [] };
}

export async function portFree(_port: number): Promise<boolean> {
  return false;
}
