// The D-19 finalization rules (WORK-05, TRUST-05): the only way an agent action on the record card,
// and later the draft card, becomes a FinalizeDecision for runtime.finalize. A correction, a Confirm
// and a Copy after the dwell each build one. An unchanged value, an early Copy and moving on build
// none, so nothing reaches the bank or trust from them. Pure and fixture-safe: types from the
// router, values only from the dependency-free taxonomy module.
import type {
  Category,
  FieldKey,
  FinalizeDecision,
  FinalizeReason,
  TriageAnswer,
  Urgency,
} from '@ratchet/router';
import { CATEGORY_KEYS, URGENCY_KEYS } from '../../../../packages/router/src/prompts/taxonomy.ts';
import type { WorkspaceView } from './view-model.ts';

// One change to a chip or a field: the new value as the picker or the editor gives it.
export type Correction = { key: 'category' | 'urgency' | FieldKey; value: string };

// While urgency shows "High? (check pending)" or "High, unverified", Confirm first asks the agent
// for the urgency (D-19), so the urgency outcome rests on an explicit choice.
export function needsUrgencyChoice(view: WorkspaceView): boolean {
  return view.urgencyState === 'high_check_pending' || view.urgencyState === 'high_unverified';
}

// The urgency the agent sees (UI-SPEC W9): High while the check is pending or unverified and after
// the check raised it; otherwise the urgency of the label on the card.
export function shownUrgency(view: WorkspaceView): Urgency | null {
  const label = view.finalized?.label ?? view.shown;
  if (label === null) return null;
  switch (view.urgencyState) {
    case 'high_check_pending':
    case 'high_unverified':
    case 'raised_after_check':
      return 'high';
    default:
      return label.urgency;
  }
}

// The label as the agent sees it: the final label once reviewed, else the answer, with the urgency
// as shown. Every decision starts from it, so a Copy or an unrelated correction never quietly lowers
// a fail-safe High.
function seenLabel(view: WorkspaceView): TriageAnswer | null {
  const label = view.finalized?.label ?? view.shown;
  const urgency = shownUrgency(view);
  if (label === null || urgency === null || view.status !== 'answered') return null;
  return { ...label, urgency };
}

// urgencyChanged: the label's urgency differs from the one the agent was shown, which only an
// explicit urgency choice does; a Copy or another chip's correction keeps it (TRUST-05).
function decision(
  view: WorkspaceView,
  label: TriageAnswer,
  reason: FinalizeReason,
  at: number,
): FinalizeDecision {
  return { label, reason, at, urgencyChanged: label.urgency !== shownUrgency(view) };
}

function isCategory(value: string): value is Category {
  return (CATEGORY_KEYS as readonly string[]).includes(value);
}

function isUrgency(value: string): value is Urgency {
  return (URGENCY_KEYS as readonly string[]).includes(value);
}

// "Confirm triage": the label as shown, finalized as confirmed. While urgency is pending or
// unverified it needs the agent's chosen urgency, and without one (Esc in the picker) there is no
// decision. After any finalization Confirm gives way to the meta row's state, so it builds none.
export function confirmDecision(
  view: WorkspaceView,
  chosenUrgency: Urgency | null,
  at: number,
): FinalizeDecision | null {
  const seen = seenLabel(view);
  if (seen === null || view.finalized !== null) return null;
  if (chosenUrgency === null) {
    return needsUrgencyChoice(view) ? null : decision(view, seen, 'confirmed', at);
  }
  if (!isUrgency(chosenUrgency)) return null;
  return decision(view, { ...seen, urgency: chosenUrgency }, 'confirmed', at);
}

// The label with one change applied, or null when the change leaves it as it is. A field keeps
// exactly what the agent typed, trimmed at both ends (UI-SPEC §9.5); values are never parsed.
function applied(seen: TriageAnswer, change: Correction): TriageAnswer | null {
  switch (change.key) {
    case 'category':
      return isCategory(change.value) && change.value !== seen.category
        ? { ...seen, category: change.value }
        : null;
    case 'urgency':
      return isUrgency(change.value) && change.value !== seen.urgency
        ? { ...seen, urgency: change.value }
        : null;
    default: {
      const value = change.value.trim();
      return value === seen[change.key] ? null : { ...seen, [change.key]: value };
    }
  }
}

// A changed chip or field: finalized as corrected with the new label. Each further change is a
// revision of the final label; changing a chip never re-runs triage (D-19, D-20).
export function correctionDecision(
  view: WorkspaceView,
  change: Correction,
  at: number,
): FinalizeDecision | null {
  const seen = seenLabel(view);
  const label = seen === null ? null : applied(seen, change);
  return label === null ? null : decision(view, label, 'corrected', at);
}

// "Copy draft": nothing before the dwell (D-19, MIN_DWELL_MS from the router). At or after it, the
// label as shown with the strongest reason so far: corrected, then confirmed, then copied. Every
// later finalization keeps the strongest reason (Confirm exists only before the first), so the
// latest reason is the strongest.
export function copyDecision(
  view: WorkspaceView,
  at: number,
  minDwellMs: number,
): FinalizeDecision | null {
  const seen = seenLabel(view);
  const answerAt = view.answer?.at;
  if (seen === null || answerAt === undefined || at - answerAt < minDwellMs) return null;
  return decision(view, seen, view.finalized?.reason ?? 'copied', at);
}
