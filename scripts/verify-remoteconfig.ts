// Diffs the live Remote Config template against the repo file (D-26):
//   node scripts/verify-remoteconfig.ts <repoTemplate> <liveCopy>
// The live copy comes from `firebase remoteconfig:get -o <scratch path>`. Both paths are required:
// a defaulted path could end up naming, and later overwriting, the repo template (Pitfall 6).
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

// Only the fields this check reads are typed; anything else in the file, such as the version and
// etag of a live template, is ignored.
export type TemplateParameter = {
  defaultValue?: { value?: unknown };
  valueType?: string;
  description?: string;
};
export type TemplateLike = {
  parameters?: Record<string, TemplateParameter>;
  conditions?: unknown;
  parameterGroups?: unknown;
};
export type TemplateDifference = { key: string; problem: string };

// One difference per parameter key that is missing on either side or differs in valueType, default
// value or description, plus one for any live conditions or parameter groups: the repo file is the
// whole template, so the live one must have neither.
export function compareTemplates(repo: TemplateLike, live: TemplateLike): TemplateDifference[] {
  const repoParameters = new Map(Object.entries(repo.parameters ?? {}));
  const liveParameters = new Map(Object.entries(live.parameters ?? {}));
  const differences: TemplateDifference[] = [];
  for (const key of new Set([...repoParameters.keys(), ...liveParameters.keys()])) {
    const inRepo = repoParameters.get(key);
    const inLive = liveParameters.get(key);
    if (inLive === undefined) {
      differences.push({ key, problem: 'missing from the live template' });
    } else if (inRepo === undefined) {
      differences.push({ key, problem: 'only in the live template' });
    } else if (!isDeepStrictEqual(comparable(inRepo), comparable(inLive))) {
      differences.push({ key, problem: 'valueType, default value or description differs' });
    }
  }
  if (!isEmpty(live.conditions)) {
    differences.push({ key: 'conditions', problem: 'the live template has conditions' });
  }
  if (!isEmpty(live.parameterGroups)) {
    differences.push({ key: 'parameterGroups', problem: 'the live template has parameter groups' });
  }
  return differences;
}

// Remote Config reads a missing valueType as STRING.
function comparable({ valueType = 'STRING', defaultValue, description }: TemplateParameter) {
  return { valueType, value: defaultValue?.value, description };
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === 'object' && Object.keys(value).length === 0;
}

function readTemplate(path: string): TemplateLike | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const [repoPath, livePath] = args;
  if (repoPath === undefined || livePath === undefined || args.length > 2) {
    console.error('usage: node scripts/verify-remoteconfig.ts <repoTemplate> <liveCopy>');
    process.exit(1);
  }
  const repo = readTemplate(repoPath);
  const live = readTemplate(livePath);
  if (repo === null || live === null) {
    console.error(`FAIL ${repo === null ? repoPath : livePath}: not a readable JSON template`);
    process.exit(1);
  }
  const differences = compareTemplates(repo, live);
  // Key names and fixed problem text only: values are never printed.
  for (const { key, problem } of differences) console.log(`FAIL ${key}: ${problem}`);
  if (differences.length > 0) process.exit(1);
  const count = Object.keys(repo.parameters ?? {}).length;
  console.log(`PASS verify-remoteconfig: ${count} parameters match, with no conditions or groups`);
}
