// Trust version keys, one per field group (D-27, TRUST-03): changing one group's prompt or schema
// resets only that group's trust. The SDK never reports the cloud model's modelVersion (research),
// so the key records it as unreported instead of leaving an empty slot.
import type { FieldGroup } from '../ports.ts';

export type VersionKeyParts = {
  teacherModelId: string;
  groupHash: string;
  chromeMajor: string;
  browserBrand: string;
};

// The parts of a version key whose change restarts trust, and so are named when it does (D-17).
export type ResetPart = 'chromeMajor' | 'browserBrand' | 'teacherModelId' | 'groupHash';

// One change of version keys, as a re-proving notice tells it (TRUST-03, W18): the field groups
// whose trust restarts, what changed, and the new values worth naming (the browser's and the cloud
// model's, and the groups whose instructions changed).
export type ResetNotice = {
  groups: FieldGroup[];
  changed: ResetPart[];
  values: {
    chromeMajor?: string;
    browserBrand?: string;
    teacherModelId?: string;
    instructions?: FieldGroup[];
  };
};

const UNREPORTED_MODEL_VERSION = 'modelVersion-unreported';

// The parts may not hold a `|`, so two different part lists can never join to the same key.
export function versionKey(group: FieldGroup, parts: VersionKeyParts): string {
  const fields = [
    group,
    parts.teacherModelId,
    parts.groupHash,
    parts.chromeMajor,
    parts.browserBrand,
  ];
  if (fields.some((field) => field.includes('|'))) {
    throw new TypeError('versionKey: a part may not contain |');
  }
  return [...fields, UNREPORTED_MODEL_VERSION].join('|');
}

// The parts a version key was built from, read back from the key, with its group; null for any
// string versionKey never builds. The parts can hold no `|`, so the split is exact.
export function versionKeyParts(
  _key: string,
): { group: FieldGroup; parts: VersionKeyParts } | null {
  // Contract stub (03-11 Task 2 RED).
  return null;
}

// What restarted trust between two boots (D-17, TRUST-03): each field group's parts last time and
// now. A change in any part restarts that group's trust, because its key changed; every change
// found joins one notice, naming the parts in a fixed order and the groups that restart. The
// first run (no parts last time) has nothing to tell.
export function resetNotices(
  _previous: Record<FieldGroup, VersionKeyParts> | null,
  _current: Record<FieldGroup, VersionKeyParts>,
): ResetNotice[] {
  // Contract stub (03-11 Task 2 RED).
  return [];
}
