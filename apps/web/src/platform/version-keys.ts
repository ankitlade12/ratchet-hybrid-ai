import { DRAFT_GROUP_HASH, type FieldGroup, versionKey } from '@ratchet/router';
// The committed freeze, imported at build time and never written (D-05, D-06): its lockHash is
// stamped into the overnight recordings.
import lock from '../../../../packages/router/prompts.lock.json' with { type: 'json' };

// The parts of the browser a trust version key records (D-05, TRUST-03).
export type BrowserParts = { chromeMajor: string; browserBrand: string };
type BrandVersion = { brand: string; version: string };
export type NavigatorLike = {
  userAgent?: string;
  userAgentData?: { brands?: readonly BrandVersion[] };
};

// The lock as this module reads it. Every field is checked at run time, as lockVersions checks the
// record page's copy (apps/web/src/dev/run-plan.ts).
export type PromptsLockLike = {
  version?: unknown;
  groups?: Partial<Record<FieldGroup, { hash?: unknown } | undefined>>;
};

const UNKNOWN = 'unknown';
const GROUPS = ['triage', 'urgency', 'draft'] as const satisfies readonly FieldGroup[];
const HASH = /^[a-f0-9]{64}$/i;

// A version-key part may not hold a `|` (versionKey refuses one), and an empty part is unknown.
function part(value: string | undefined): string {
  const text = (value ?? '').trim().replaceAll('|', '-');
  return text === '' ? UNKNOWN : text;
}

// Brand and major version from navigator.userAgentData: Google Chrome first, then Chromium, then
// the first brand that is not a GREASE entry ("Not A;Brand" and its variants). Without one, the
// major comes from the user agent's Chrome/<major> and the brand stays unknown, because Edge, Brave
// and Opera all write Chrome/ there too.
export function browserParts(nav: NavigatorLike | undefined): BrowserParts {
  const brands = nav?.userAgentData?.brands ?? [];
  const entry =
    brands.find((item) => item.brand === 'Google Chrome') ??
    brands.find((item) => item.brand === 'Chromium') ??
    brands.find((item) => !item.brand.trim().startsWith('Not'));
  if (entry !== undefined) {
    return { chromeMajor: part(entry.version.split('.')[0]), browserBrand: part(entry.brand) };
  }
  const major = /Chrome\/(\d+)/.exec(nav?.userAgent ?? '')?.[1];
  return { chromeMajor: part(major), browserBrand: UNKNOWN };
}

// Production trust version keys (D-05): triage and urgency from the lock's group hashes, draft from
// the draft prompt's own golden hash (plan 03-12, D-06: the lock's draft group stays "unfrozen" and
// is still checked, but no longer used for the key), the clamped teacher model ID, and the browser
// parts. A lock that fails lockVersions' checks throws, so the Workspace never learns under a key it
// cannot vouch for.
export function productionVersionKeys(
  frozen: PromptsLockLike,
  env: { teacherModelId: string } & BrowserParts,
): { promptVersion: string; versionKeys: Record<FieldGroup, string> } {
  if (typeof frozen.version !== 'string' || frozen.version === '') {
    throw new TypeError('prompts-lock.version is missing');
  }
  const keys: Partial<Record<FieldGroup, string>> = {};
  for (const group of GROUPS) {
    const hash = frozen.groups?.[group]?.hash;
    const valid =
      typeof hash === 'string' && (HASH.test(hash) || (group === 'draft' && hash === 'unfrozen'));
    if (!valid) throw new TypeError(`prompts-lock.groups.${group}.hash is missing or malformed`);
    keys[group] = versionKey(group, {
      teacherModelId: part(env.teacherModelId),
      groupHash: group === 'draft' ? DRAFT_GROUP_HASH : hash,
      chromeMajor: part(env.chromeMajor),
      browserBrand: part(env.browserBrand),
    });
  }
  const { triage, urgency, draft } = keys;
  if (triage === undefined || urgency === undefined || draft === undefined) {
    throw new TypeError('prompts-lock: a field group has no key');
  }
  return { promptVersion: frozen.version, versionKeys: { triage, urgency, draft } };
}

// The keys for this build's lock.
export function bundledVersionKeys(env: { teacherModelId: string } & BrowserParts) {
  return productionVersionKeys(lock, env);
}
