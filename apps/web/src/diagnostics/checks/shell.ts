import {
  EXTENSION_ID,
  type HandoffMessage,
  type OpenOutcome,
  type ShellFacts,
} from '@ratchet/bridge';
import type { CheckOutcome } from '../run.ts';

// Lines as the shell counts them in its open records (lineCount in apps/extension): split on
// CRLF, CR or LF, and none in an empty selection, so the two counts compare.
export function selectionStats(text: string): { length: number; lines: number } {
  return { length: text.length, lines: text === '' ? 0 : text.split(/\r\n|\r|\n/).length };
}

// D-15 check 7: a multi-line selection read through executeScript arrives with its line breaks.
// The selection is ticket text, so only its length, line count and read path are reported; the
// text is never stored, rendered or returned (C-17).
export function checkSelectionHandoff(
  handoff: Pick<HandoffMessage, 'text' | 'via'> | null,
): CheckOutcome {
  if (handoff === null) {
    return { ok: false, detail: { received: false, length: null, lines: null, via: null } };
  }
  const { length, lines } = selectionStats(handoff.text);
  return {
    ok: handoff.via === 'executeScript' && lines >= 2,
    detail: { received: true, length, lines, via: handoff.via },
  };
}

// The matrix runs twice, and storage.session keeps the open log across the Site access change.
// An open belongs to this run when its host permission, measured at the gesture, matches the
// panel page's own, measured at its load, so a Run A open can never pass or fail a Run B page.
export function runOpens(facts: ShellFacts): OpenOutcome[] {
  return facts.opens.filter((open) => open.hostPermission === facts.hostPermission);
}

// By time, not by place: two gestures can finish their reads, and so their appends, out of order.
function latest(opens: readonly OpenOutcome[], trigger: OpenOutcome['trigger']) {
  let found: OpenOutcome | undefined;
  for (const open of opens) {
    if (open.trigger === trigger && (found === undefined || open.at >= found.at)) found = open;
  }
  return found;
}

// D-15 checks 6 and 8, from this run's shell facts. Each trigger's latest open keeps its outcome
// and read path even when its panel page was closed before Copy. crossRun flags a page that
// outlived a Site access change: an open at or after its load with the other host permission.
export function checkPanelGesture(facts: ShellFacts | null): CheckOutcome {
  if (facts === null) return { ok: false, detail: { code: 'no-shell-facts' } };
  const opens = runOpens(facts);
  const menu = latest(opens, 'menu');
  const command = latest(opens, 'command');
  const crossRun = facts.opens.some(
    (open) => open.at >= facts.panelLoadedAt && open.hostPermission !== facts.hostPermission,
  );
  const extensionIdMatches = facts.extensionId === EXTENSION_ID;
  return {
    ok: menu?.ok === true && !crossRun && extensionIdMatches,
    detail: {
      menuOk: menu?.ok ?? null,
      menuVia: menu?.via ?? null,
      menuLines: menu?.lines ?? null,
      commandOk: command?.ok ?? null,
      commandVia: command?.via ?? null,
      commandLines: command?.lines ?? null,
      crossRun,
      extensionIdMatches,
      hostPermission: facts.hostPermission,
      shortcutAssigned: facts.shortcut !== '',
      panelLoads: facts.panelLoads,
      onOpenedCount: facts.onOpenedCount,
      panelLoadedAt: facts.panelLoadedAt,
    },
  };
}
