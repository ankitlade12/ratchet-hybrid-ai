import { readFileSync } from 'node:fs';

const REQUIRED_EXCLUSIONS = [
  '**/.*',
  '**/.*/**',
  'datasets/**',
  '**/datasets/**',
  'recordings/**',
  '**/recordings/**',
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Validate directory namespaces, not file contents: renamed or bundled private content needs
// a separate provenance policy. Exact patterns keep this guard independent of glob semantics.
export function validateHostingArtifacts(config: unknown): string | undefined {
  if (!isObject(config) || !isObject(config.hosting)) return 'expected single hosting object';
  const { public: publicRoot, ignore } = config.hosting;
  if (publicRoot !== 'apps/web/dist') return 'unexpected hosting public root';
  if (!Array.isArray(ignore) || !ignore.every((pattern) => typeof pattern === 'string')) {
    return 'expected string array for hosting ignore';
  }
  if (!REQUIRED_EXCLUSIONS.every((pattern) => ignore.includes(pattern))) {
    return 'missing required hosting artifact exclusion';
  }
  return undefined;
}

function main(args: string[]): number {
  if (args.length > 1) {
    console.error('FAIL expected at most one config path');
    return 1;
  }
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(args[0] ?? 'firebase.json', 'utf8'));
  } catch {
    console.error('FAIL cannot read or parse hosting config');
    return 1;
  }
  const failure = validateHostingArtifacts(config);
  if (failure) {
    console.error(`FAIL ${failure}`);
    return 1;
  }
  console.log('PASS gate-hosting-artifacts');
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
