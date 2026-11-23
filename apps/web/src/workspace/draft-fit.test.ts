import { describe, expect, it } from 'vitest';
import { FIT_MIN_LINES, type FitMeasure, fitEditorHeight } from './draft-fit.ts';

// The tab's draft editor ends above its Copy row at first show and shows whole lines (finish
// verdict 1, R1; UI-SPEC A16). The numbers are the Workspace's own at 1280 × 800 with the test
// band: the editor's 15px text on a 22.5px line, 8px padding and a 1px outline top and bottom, a
// Copy row of 110px under it, and the tab's cap of min(60vh, 480px).
const TAB: FitMeasure = {
  viewport: 800,
  editorTop: 530,
  tail: 110,
  cap: Math.min(0.6 * 800, 480),
  fontSize: 15,
  lineHeight: 22.5,
  paddingTop: 8,
  paddingBottom: 8,
  borderTop: 1,
  borderBottom: 1,
};
// Above the first line: the top outline and padding. Under the last whole line at rest: the
// bottom outline and the next line's leading over its em box, (22.5 − 15) / 2, where no letter is.
const ABOVE = 1 + 8;
const BELOW = 1 + 3.75;

describe('fitEditorHeight', () => {
  it('ends the draft card at or above the viewport’s bottom edge', () => {
    const height = fitEditorHeight(TAB);
    expect(height).not.toBeNull();
    expect(TAB.editorTop + (height ?? 0) + TAB.tail).toBeLessThanOrEqual(TAB.viewport);
  });

  it('shows whole lines at rest, and under the last one only the next line’s leading', () => {
    const height = fitEditorHeight(TAB) ?? 0;
    const lines = (height - ABOVE - BELOW) / TAB.lineHeight;
    // 160px of room: 6 whole lines (146.25 / 22.5 = 6.5), never the 7th cut through its letters.
    expect(lines).toBe(6);
    expect(height).toBe(148.75);
    // What shows of the 7th line is shallower than the leading above its letters.
    const peek = height - TAB.borderBottom - (ABOVE + lines * TAB.lineHeight);
    expect(peek).toBeLessThanOrEqual((TAB.lineHeight - TAB.fontSize) / 2);
  });

  // Finish verdict 2's remedy for R1 under a tall record: when the Copy row would leave the
  // viewport, the editor shrinks to its minimum, the greeting and the first sentence, in whole lines,
  // and the draft scrolls inside it (deferred item R1 tall).
  it('shows the draft’s first paragraph, the greeting and its first sentence, and never fewer lines', () => {
    const fourLines = ABOVE + FIT_MIN_LINES * TAB.lineHeight + BELOW;
    const room = (space: number) => ({ ...TAB, editorTop: TAB.viewport - TAB.tail - space });
    expect(fitEditorHeight(room(fourLines))).toBe(fourLines);
    // A pixel short of four lines: still the four, so the Copy row is a few pixels from the edge.
    expect(fitEditorHeight(room(fourLines - 1))).toBe(fourLines);
    // A tall record (the practice meter, an open explainer) leaves no room at all: the four again,
    // and the page scrolls to the Copy row under them.
    expect(fitEditorHeight({ ...TAB, editorTop: 648 })).toBe(fourLines);
    expect(fitEditorHeight({ ...TAB, editorTop: 2_000 })).toBe(fourLines);
  });

  it('never grows past the tab’s own cap, still in whole lines', () => {
    const tall = { ...TAB, viewport: 2000, cap: 480 };
    const height = fitEditorHeight(tall) ?? 0;
    expect(height).toBeLessThanOrEqual(480);
    expect(height).toBe(ABOVE + 20 * TAB.lineHeight + BELOW);
  });

  it('shows no more of the next line than the padding has room for', () => {
    // With a 2px bottom padding the next line shows 2px, not its whole 3.75px of leading.
    const tight = fitEditorHeight({ ...TAB, paddingBottom: 2 }) ?? 0;
    expect(tight - ABOVE - 6 * TAB.lineHeight).toBe(1 + 2);
  });

  it('gives no height for a measure it can’t use', () => {
    expect(fitEditorHeight({ ...TAB, lineHeight: 0 })).toBeNull();
    expect(fitEditorHeight({ ...TAB, lineHeight: Number.NaN })).toBeNull();
    expect(fitEditorHeight({ ...TAB, editorTop: Number.POSITIVE_INFINITY })).toBeNull();
    expect(fitEditorHeight({ ...TAB, fontSize: 30 })).toBeNull();
  });
});
