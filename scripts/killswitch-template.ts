// Writes the kill-switch template for D-33's Remote Config round trip (04-06's approval batch):
//   node scripts/killswitch-template.ts <repoTemplate> <out>
// <out> is the committed template with only local_routing_kill_switch's default value turned to
// "true". The committed template is only ever read, and an output path inside this repository is
// refused (T-04-17), so the scratch template can't be committed, and the repo's own predeploy never
// deploys it. It prints only the output's file name and "ok", never a path or a value.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'local_routing_kill_switch';
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

type Parameter = { defaultValue?: { value?: unknown } };

// A copy of the template with only the kill switch's default turned on; it throws when the template
// has no such default.
export function killSwitchTemplate(template: unknown): unknown {
  const copy = structuredClone(template) as { parameters?: Record<string, Parameter> } | null;
  const parameter = copy?.parameters?.[KEY];
  if (typeof parameter?.defaultValue !== 'object' || parameter.defaultValue === null) {
    throw new Error(`the template has no ${KEY} default`);
  }
  parameter.defaultValue.value = 'true';
  return copy;
}

// The path as the file system names it, following symlinks through the parts that exist.
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

// Whether a path lies inside the repository, the repository itself included.
export function insideRepo(path: string, root: string = REPO_ROOT): boolean {
  const target = resolve(real(dirname(resolve(path))), basename(path));
  const from = relative(real(root), target);
  return !(from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const [templatePath, outPath] = args;
  if (templatePath === undefined || outPath === undefined || args.length > 2) {
    console.error('usage: node scripts/killswitch-template.ts <repoTemplate> <out>');
    process.exit(1);
  }
  if (insideRepo(outPath) || real(outPath) === real(templatePath)) {
    console.error(
      'FAIL the output path is inside the repository: write the scratch template outside it',
    );
    process.exit(1);
  }
  let written: unknown;
  try {
    written = killSwitchTemplate(JSON.parse(readFileSync(templatePath, 'utf8')));
  } catch {
    console.error(`FAIL the template is not readable JSON with a ${KEY} default`);
    process.exit(1);
  }
  writeFileSync(outPath, `${JSON.stringify(written, null, 2)}\n`);
  console.log(`${basename(outPath)} ok`);
}
