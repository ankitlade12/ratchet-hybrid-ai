// RED stub: the contract's name only.
import type { FieldGroup } from '../ports.ts';

export type VersionKeyParts = {
  teacherModelId: string;
  groupHash: string;
  chromeMajor: string;
  browserBrand: string;
};

export function versionKey(_group: FieldGroup, _parts: VersionKeyParts): string {
  return '';
}
