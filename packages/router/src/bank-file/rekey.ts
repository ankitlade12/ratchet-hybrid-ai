// What a file's trust means on this device (D-22, D-24, TRUST-03). Trust is keyed by field group and
// version key, so a record applies only under this device's own key: another Chrome major, browser,
// cloud model or set of instructions is evidence about something else. trustFit says which records
// apply and, for the rest, which parts of the key differ. rekeySeed carries Ratchet's sample inbox
// across the one difference that is no evidence against it, the browser: it changes the Chrome major
// and brand and refuses a seed made with another teacher model or other instructions, because trust
// earned under those doesn't cover these. Pure; nothing here reads a clock or a store.
import {
  type ResetPart,
  type VersionKeyParts,
  versionKey,
  versionKeyParts,
} from '../core/version-key.ts';
import type { BankFile, BankFileGroup, BankFileTrust } from './format.ts';

// This device's own keys for the two groups a file carries.
export type CurrentKeys = Readonly<Record<BankFileGroup, string>>;

// The parts of a version key, in the fixed order a notice and the preview name them in.
const PART_ORDER: readonly ResetPart[] = [
  'chromeMajor',
  'browserBrand',
  'teacherModelId',
  'groupHash',
];

const GROUPS: readonly BankFileGroup[] = ['triage', 'urgency'];

export type TrustFit =
  | { record: BankFileTrust; applies: true }
  | { record: BankFileTrust; applies: false; differs: ResetPart[] };

function partsOf(key: string): VersionKeyParts | undefined {
  return versionKeyParts(key)?.parts;
}

// Per record of the file: it applies under an equal key, or it doesn't and these parts differ. A key
// whose parts can't be read differs in none that can be named.
export function trustFit(file: Pick<BankFile, 'trust'>, current: CurrentKeys): TrustFit[] {
  return (file.trust ?? []).map((record): TrustFit => {
    if (record.versionKey === current[record.group]) return { record, applies: true };
    const there = partsOf(record.versionKey);
    const here = partsOf(current[record.group]);
    const differs =
      there === undefined || here === undefined
        ? []
        : PART_ORDER.filter((part) => there[part] !== here[part]);
    return { record, applies: false, differs };
  });
}

export type RekeyResult =
  | { ok: true; file: BankFile }
  | { ok: false; reason: 'teacher' | 'prompt' };

// Moves a seed to this browser's keys: only the Chrome major and the browser's brand change, through
// versionKeyParts and versionKey, so the teacher model and the instructions hash stay the ones the
// recording was made under. The seed is refused when either differs from this build's, in any of its
// trust records or in the keys its provenance recorded, naming the teacher model first. Examples keep
// everything but their version string, which becomes this device's triage key. The recorded keys stay
// in the provenance, and re-keying a re-keyed seed changes nothing.
export function rekeySeed(file: BankFile, current: CurrentKeys): RekeyResult {
  const recorded = [
    ...(file.trust ?? []).map((record) => ({ group: record.group, key: record.versionKey })),
    ...(file.provenance === undefined
      ? []
      : GROUPS.map((group) => ({
          group,
          key: file.provenance?.recordedVersionKeys[group] ?? '',
        }))),
  ].map(({ group, key }) => ({ group, there: partsOf(key), here: partsOf(current[group]) }));
  if (recorded.some(({ there, here }) => there?.teacherModelId !== here?.teacherModelId)) {
    return { ok: false, reason: 'teacher' };
  }
  if (recorded.some(({ there, here }) => there?.groupHash !== here?.groupHash)) {
    return { ok: false, reason: 'prompt' };
  }
  const moved = (group: BankFileGroup, key: string): string => {
    const there = partsOf(key);
    const here = partsOf(current[group]);
    if (there === undefined || here === undefined) return current[group];
    return versionKey(group, {
      ...there,
      chromeMajor: here.chromeMajor,
      browserBrand: here.browserBrand,
    });
  };
  const trust = file.trust?.map((record) => ({
    ...record,
    versionKey: moved(record.group, record.versionKey),
  }));
  return {
    ok: true,
    file: {
      ...file,
      examples: file.examples.map((example) => ({ ...example, version: current.triage })),
      ...(trust === undefined ? {} : { trust }),
    },
  };
}
