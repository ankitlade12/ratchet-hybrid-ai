import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Exact pins and the committed lockfile are the supply-chain control: no range may let npm pick a
// version nobody reviewed, and the runtime pins keep every command on the same Node and Java.

const root = new URL('../../', import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, root), 'utf8');
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SPEC_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

type PackageJson = Partial<Record<(typeof SPEC_FIELDS)[number], Record<string, string>>> & {
  name?: string;
  version?: string;
  engines?: Record<string, string>;
};

// The root package.json and each workspace's that exists, so new workspaces are checked as added.
const packageFiles = [
  'package.json',
  ...['apps', 'packages'].flatMap((dir) =>
    readdirSync(new URL(`${dir}/`, root))
      .map((name) => `${dir}/${name}/package.json`)
      .filter((file) => existsSync(new URL(file, root))),
  ),
];
const packages: [string, PackageJson][] = packageFiles.map((file) => [
  file,
  JSON.parse(readText(file)),
]);
const workspaceVersions = new Map(
  packages.filter(([file]) => file !== 'package.json').map(([, pkg]) => [pkg.name, pkg.version]),
);

function specs(pkg: PackageJson): [string, string][] {
  return SPEC_FIELDS.flatMap((field) => Object.entries(pkg[field] ?? {}));
}

// Settings from an .ini-style file such as .npmrc: one `key=value` per line.
function iniSettings(text: string): Map<string, string> {
  const settings = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const [, key, value] = line.match(/^\s*([^#;=\s][^=]*?)\s*=\s*(.*?)\s*$/) ?? [];
    if (key !== undefined && value !== undefined) settings.set(key, value);
  }
  return settings;
}

// The [tools] table of mise.toml: one `name = "version"` per line.
const TOOL_LINE = /^([\w.-]+)\s*=\s*"([^"]*)"\s*(?:#.*)?$/;
function miseTools(text: string): Map<string, string> {
  const tools = new Map<string, string>();
  let inTools = false;
  for (const line of text.split(/\r?\n/).map((raw) => raw.trim())) {
    if (line.startsWith('[')) {
      inTools = line === '[tools]';
      continue;
    }
    const [, name, version] = (inTools && line.match(TOOL_LINE)) || [];
    if (name !== undefined && version !== undefined) tools.set(name, version);
  }
  return tools;
}

describe('exact npm pins', () => {
  it('finds the root package.json and each workspace package.json', () => {
    expect(packageFiles).toEqual(
      expect.arrayContaining([
        'package.json',
        'apps/extension/package.json',
        'apps/web/package.json',
        'packages/bridge/package.json',
      ]),
    );
  });

  it.each(packages)('%s pins every dependency to an exact version', (_file, pkg) => {
    expect(specs(pkg).filter(([, spec]) => !EXACT.test(spec))).toEqual([]);
  });

  it('every @ratchet/* dependency names that workspace version', () => {
    const mismatched = packages.flatMap(([file, pkg]) =>
      specs(pkg)
        .filter(([name]) => name.startsWith('@ratchet/'))
        .filter(([name, spec]) => spec !== workspaceVersions.get(name))
        .map(([name, spec]) => `${file}: ${name}@${spec}`),
    );
    expect(mismatched).toEqual([]);
  });
});

describe('runtime pins', () => {
  it('.npmrc enforces engine-strict and save-exact', () => {
    const npmrc = iniSettings(readText('.npmrc'));
    expect(npmrc.get('engine-strict')).toBe('true');
    expect(npmrc.get('save-exact')).toBe('true');
  });

  it('the root package requires node ^24.12.0', () => {
    const rootPackage: PackageJson = JSON.parse(readText('package.json'));
    expect(rootPackage.engines?.node).toBe('^24.12.0');
  });

  it('mise.toml pins node 24.22.3 and java temurin-21', () => {
    const tools = miseTools(readText('mise.toml'));
    expect(tools.get('node')).toBe('24.22.3');
    expect(tools.get('java')).toBe('temurin-21');
  });
});
