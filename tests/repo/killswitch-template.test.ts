import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

// The scratch template for D-33's kill-switch round trip (04-06's approval batch): a copy of the
// committed Remote Config template whose only difference is local_routing_kill_switch's default,
// "true", written outside the repository so it can never be committed or deployed by the normal
// predeploy. The committed template is only ever read (T-04-17).
const SCRIPT = fileURLToPath(new URL('../../scripts/killswitch-template.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const TEMPLATE = join(REPO_ROOT, 'remoteconfig.template.json');

describe('scripts/killswitch-template.ts (D-33)', () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function scratch(): string {
    const dir = mkdtempSync(join(tmpdir(), 'ratchet-killswitch-'));
    temps.push(dir);
    return dir;
  }

  // Runs the CLI from an empty scratch folder.
  function run(args: string[]) {
    return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: scratch(), encoding: 'utf8' });
  }

  it('writes the committed template with only the kill switch’s default turned to "true"', () => {
    const before = readFileSync(TEMPLATE, 'utf8');
    const out = join(scratch(), 'killswitch.template.json');
    const result = run([TEMPLATE, out]);
    expect(result.status).toBe(0);
    // Only the output's file name and "ok": no path, no value.
    expect(result.stdout).toBe('killswitch.template.json ok\n');
    const written = JSON.parse(readFileSync(out, 'utf8'));
    expect(written.parameters.local_routing_kill_switch.defaultValue.value).toBe('true');
    const expected = JSON.parse(before);
    expect(expected.parameters.local_routing_kill_switch.defaultValue.value).toBe('false');
    expected.parameters.local_routing_kill_switch.defaultValue.value = 'true';
    expect(written).toEqual(expected);
    // The committed template is read, never written.
    expect(readFileSync(TEMPLATE, 'utf8')).toBe(before);
  });

  it('refuses an output path inside the repository, the committed template included, and writes nothing', () => {
    const before = readFileSync(TEMPLATE, 'utf8');
    for (const out of [
      join(REPO_ROOT, 'killswitch.template.json'),
      join(REPO_ROOT, 'scripts', 'killswitch.template.json'),
      TEMPLATE,
    ]) {
      const result = run([TEMPLATE, out]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/inside the repository/);
      if (out !== TEMPLATE) expect(existsSync(out)).toBe(false);
    }
    expect(readFileSync(TEMPLATE, 'utf8')).toBe(before);
  });

  it('refuses a template without the kill switch, and needs both paths', () => {
    const dir = scratch();
    const other = join(dir, 'other.json');
    writeFileSync(
      other,
      JSON.stringify({ parameters: { trust_tau: { defaultValue: { value: '0.9' } } } }),
    );
    const out = join(dir, 'out.json');
    expect(run([other, out]).status).not.toBe(0);
    expect(existsSync(out)).toBe(false);
    const usage = run([TEMPLATE]);
    expect(usage.status).not.toBe(0);
    expect(usage.stderr).toContain('usage: node scripts/killswitch-template.ts');
  });
});
