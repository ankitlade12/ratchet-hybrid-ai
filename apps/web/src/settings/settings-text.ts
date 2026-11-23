// Settings' words (UI-SPEC §13 S2 to S5, §14 E11, §17): every sentence the Settings cards print,
// built from plain values, so each reads one way and the tests pin it. Pure: values only from the
// Workspace's dependency-free format module.
import { formatCount, plural } from '../workspace/format.ts';

// S3, the example bank.
export function bankCountLine(total: number, excluded: number): string {
  return `${plural(total, 'example', 'examples')} on this device · ${formatCount(excluded)} excluded`;
}

export const BANK_EXPLAINER =
  'Reviewed tickets join the example bank. Nano uses the 3 most similar as examples, and they stay on this device.';

export function bankEmptyLine(min: number): string {
  return `The example bank is empty. Tickets join it when you confirm, correct or copy them. Nano needs ${formatCount(min)} before it can answer on its own.`;
}

export const BANK_ALREADY_EMPTY = 'The example bank is already empty.';

export const CLEAR_TITLE = 'Clear the example bank?';

export function clearDialogBody(count: number): string {
  const what = count === 1 ? 'the 1 example' : `all ${formatCount(count)} examples`;
  return `This deletes ${what} in this browser and resets trust for triage, urgency and drafts to n=0. Tickets go to the cloud until Nano re-proves itself. Other Ratchet tabs and panels on this device update too. This can’t be undone.`;
}

export const CLEARED_STATUS = 'Example bank cleared. Trust restarts at n=0.';

// E11, said where the action was taken.
export const CLEAR_FAILED = 'Ratchet couldn’t clear the example bank. Nothing was deleted.';
export const READ_FAILED = 'Ratchet couldn’t read this from storage. Reload Ratchet to try again.';
