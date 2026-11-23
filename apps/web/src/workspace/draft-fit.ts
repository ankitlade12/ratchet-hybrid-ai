// The tab's draft editor fits the viewport (finish verdict 1, R1; UI-SPEC A16). Measured as if the
// page were at the top, the editor's box ends where the draft card's Copy row, under it, ends at the
// viewport's bottom edge, so the check list and Copy draft are in view and nothing covers a line of
// the draft; the draft scrolls inside the box. At rest the box shows whole lines: under the last
// one it shows only the next line's leading, where no letter starts, so no line is cut through its
// letters. Under a tall record (the practice meter, an open explainer, a note) it never shows fewer
// than FIT_MIN_LINES: the box shrinks to that minimum, and where even that leaves the Copy row past
// the fold, the page scrolls to it (finish verdict 2's remedy for R1 under a tall record). Nothing
// is drawn over the draft either way. Pure: the editor measures, this decides.

// The draft's greeting, the blank line and the first two lines of its first sentence.
export const FIT_MIN_LINES = 4;

export type FitMeasure = {
  // The viewport's height.
  viewport: number;
  // The top of the editor's box on the page, as if the page were scrolled to its top.
  editorTop: number;
  // From the bottom of the editor's box to the bottom of the draft card: the Copy row and the
  // card's own padding and border.
  tail: number;
  // The tab's own maximum for the editor, min(60vh, 480px) (UI-SPEC W11, the D-39 budget).
  cap: number;
  // The editor's type and box, in px.
  fontSize: number;
  lineHeight: number;
  paddingTop: number;
  paddingBottom: number;
  borderTop: number;
  borderBottom: number;
};

// The editor's height in px that ends the draft card at the viewport's bottom edge, in whole lines,
// and never under FIT_MIN_LINES of them; null when the measure is unusable.
export function fitEditorHeight(measure: FitMeasure): number | null {
  if (!Object.values(measure).every(Number.isFinite)) return null;
  const { viewport, editorTop, tail, cap, fontSize, lineHeight } = measure;
  if (lineHeight <= 0 || fontSize <= 0 || fontSize > lineHeight) return null;
  const above = measure.borderTop + measure.paddingTop;
  // Half the leading sits above a line's em box: the next line shows only that much, never a letter.
  const below = measure.borderBottom + Math.min(measure.paddingBottom, (lineHeight - fontSize) / 2);
  const room = Math.min(viewport - editorTop - tail, cap);
  const lines = Math.max(FIT_MIN_LINES, Math.floor((room - above - below) / lineHeight));
  return above + lines * lineHeight + below;
}
