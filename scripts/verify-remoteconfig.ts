// Diffs the live Remote Config template against the repo file (D-26):
//   node scripts/verify-remoteconfig.ts <repoTemplate> <liveCopy>
// The live copy comes from `firebase remoteconfig:get -o <scratch path>`.
import { readFileSync } from 'node:fs';

// Only the fields this check reads are typed; anything else in the file is ignored.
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

// RED stub: a whole-file string compare with defaulted paths, the approach the plan rules out.
export function compareTemplates(repo: TemplateLike, live: TemplateLike): TemplateDifference[] {
  return JSON.stringify(repo) === JSON.stringify(live)
    ? []
    : [{ key: 'template', problem: 'differs' }];
}

if (import.meta.main) {
  const [repoPath = 'remoteconfig.template.json', livePath = repoPath] = process.argv.slice(2);
  const differences = compareTemplates(
    JSON.parse(readFileSync(repoPath, 'utf8')),
    JSON.parse(readFileSync(livePath, 'utf8')),
  );
  for (const { key, problem } of differences) console.log(`FAIL ${key}: ${problem}`);
  if (differences.length > 0) process.exit(1);
  console.log('PASS');
}
