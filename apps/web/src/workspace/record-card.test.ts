// W6's note for a cloud double-check that came back different: it names each part where the cloud
// differs from what the record now holds, so once the agent has set a chip to the cloud's value it
// stops asking for that change (code review B IN-05).
import { describe, expect, test } from 'vitest';
import { doubleCheckNote } from './record-card.tsx';
import { doubleChecked, NANO } from './test-views.ts';
import { reduce, type WorkspaceView } from './view-model.ts';

// The agent's decision on the ticket, as the router's finalized event records it.
function decided(view: WorkspaceView, label: typeof NANO): WorkspaceView {
  return reduce(view, {
    v: 1,
    ticketId: view.ticketId,
    seq: 99,
    at: 9_000,
    type: 'finalized',
    reason: 'corrected',
    label,
  });
}

describe('the double-check note (W6)', () => {
  const changed = doubleChecked('changed');

  test('names what the cloud says against what the record shows', () => {
    expect(doubleCheckNote(changed)).toBe(
      'the cloud says Category Wrong item (shown: Damaged item). If the cloud is right, change the chip.',
    );
  });

  test('is gone once the agent has set the chip to the cloud’s value', () => {
    expect(doubleCheckNote(decided(changed, { ...NANO, category: 'wrong_item' }))).toBeNull();
  });

  test('reads against the agent’s decision: a part left as shown, and one set away from the cloud', () => {
    expect(doubleCheckNote(decided(changed, { ...NANO, urgency: 'high' }))).toBe(
      'the cloud says Category Wrong item (shown: Damaged item), Urgency Medium (shown: High). If the cloud is right, change the chip.',
    );
  });
});
