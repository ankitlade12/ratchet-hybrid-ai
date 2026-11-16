import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareTemplates,
  type TemplateLike,
  type TemplateParameter,
} from '../../scripts/verify-remoteconfig.ts';

const SCRIPT = fileURLToPath(new URL('../../scripts/verify-remoteconfig.ts', import.meta.url));
// A file with the repo template's name sits in each CLI scratch folder, so a CLI that defaulted
// either path would find it and pass instead of refusing.
const TEMPLATE_FILE_NAME = 'remoteconfig.template.json';

const tau = {
  defaultValue: { value: '0.9' },
  valueType: 'NUMBER',
  description: 'Trust bound τ. Default 0.9.',
};
const model = {
  defaultValue: { value: 'gemini-3.8-flash' },
  valueType: 'STRING',
  description: 'Cloud model ID. Default gemini-3.8-flash.',
};
const repo: TemplateLike = { parameters: { trust_tau: tau, cloud_model_id: model } };
const { valueType: _string, ...modelWithoutValueType } = model;

describe('compareTemplates', () => {
  it('finds no difference between a template and an identical copy', () => {
    expect(compareTemplates(repo, structuredClone(repo))).toEqual([]);
  });

  it.each<[string, TemplateParameter]>([
    ['default value', { ...tau, defaultValue: { value: '0.85' } }],
    ['valueType', { ...tau, valueType: 'STRING' }],
    ['description', { ...tau, description: 'Trust bound τ. Default 0.85.' }],
  ])('finds one difference, naming the key, when the %s changed', (_field, changed) => {
    const live = { parameters: { trust_tau: changed, cloud_model_id: model } };
    expect(compareTemplates(repo, live).map(({ key }) => key)).toEqual(['trust_tau']);
  });

  it('finds one difference, naming the key, when the live template lacks a parameter', () => {
    const live = { parameters: { trust_tau: tau } };
    expect(compareTemplates(repo, live).map(({ key }) => key)).toEqual(['cloud_model_id']);
  });

  it('finds one difference, naming the key, when the live template has an extra parameter', () => {
    const live = { parameters: { trust_tau: tau, cloud_model_id: model, console_only: model } };
    expect(compareTemplates(repo, live).map(({ key }) => key)).toEqual(['console_only']);
  });

  it('finds one difference when the live template has conditions', () => {
    const live = { ...structuredClone(repo), conditions: [{ name: 'beta', expression: 'true' }] };
    expect(compareTemplates(repo, live).map(({ key }) => key)).toEqual(['conditions']);
  });

  it('finds one difference when the live template has parameter groups', () => {
    const live = { ...structuredClone(repo), parameterGroups: { trust: { parameters: {} } } };
    expect(compareTemplates(repo, live).map(({ key }) => key)).toEqual(['parameterGroups']);
  });

  it('reads a missing valueType as STRING, on either side', () => {
    const live = { parameters: { trust_tau: tau, cloud_model_id: modelWithoutValueType } };
    expect(compareTemplates(repo, live)).toEqual([]);
    expect(compareTemplates(live, repo)).toEqual([]);
  });

  it('ignores the version and etag the live template carries', () => {
    const live = {
      ...structuredClone(repo),
      conditions: [],
      version: { versionNumber: '1', updateTime: '2026-11-16T05:00:00Z' },
      etag: 'etag-591120156735-1',
    };
    expect(compareTemplates(repo, live)).toEqual([]);
  });
});

describe('the verify-remoteconfig CLI', () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  // Runs the CLI from an empty scratch folder, so no path can resolve to the repo's template.
  function run(files: Record<string, TemplateLike>, args: string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'ratchet-rc-'));
    temps.push(dir);
    for (const [name, template] of Object.entries(files)) {
      writeFileSync(join(dir, name), JSON.stringify(template, null, 2));
    }
    return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });
  }

  it('prints PASS and exits 0 when the live copy matches', () => {
    const result = run({ 'repo.json': repo, 'live.json': repo }, ['repo.json', 'live.json']);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^PASS\b/m);
  });

  it('prints one FAIL line naming only the key, and exits 1, when a default differs', () => {
    const live = { parameters: { trust_tau: { ...tau, defaultValue: { value: '0.85' } } } };
    const changed = { parameters: { ...live.parameters, cloud_model_id: model } };
    const result = run({ 'repo.json': repo, 'live.json': changed }, ['repo.json', 'live.json']);
    expect(result.status).toBe(1);
    const failLines = result.stdout.split('\n').filter((line) => line.startsWith('FAIL'));
    expect(failLines).toHaveLength(1);
    expect(failLines[0]).toMatch(/^FAIL trust_tau\b/);
    expect(`${result.stdout}${result.stderr}`).not.toContain('0.85');
  });

  it.each<[string, string[]]>([
    ['no path', []],
    ['only the repo path', ['repo.json']],
  ])('requires both paths, and exits 1 given %s', (_label, args) => {
    const result = run({ 'repo.json': repo, [TEMPLATE_FILE_NAME]: repo }, args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('usage: node scripts/verify-remoteconfig.ts');
    expect(result.stdout).not.toMatch(/^PASS\b/m);
  });
});
