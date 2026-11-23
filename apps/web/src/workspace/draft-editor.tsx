// The draft editor (UI-SPEC W11 "Editor"; D-10, D-12): a real <textarea> labelled "Draft reply",
// never contenteditable, over an aria-hidden backdrop that mirrors its text with identical metrics.
// The textarea's own background is transparent, so each unfilled [placeholder] shows through in the
// caution field with a 1 px caution-mark underline while the textarea draws the text itself; the
// draft check lists each one by name, so colour is never the only signal. The backdrop scrolls with
// the textarea. Read-only while the draft streams; Esc hands focus back to the card. In the tab its
// box fits the viewport above the card's Copy row (draft-fit.ts). Fixture-safe: preact only, the
// placeholder pattern from the draft check, and the pure fit.
import type { Ref, RefObject } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { PLACEHOLDER_PATTERN } from './draft-check.ts';
import { fitEditorHeight } from './draft-fit.ts';

export type DraftEditorProps = {
  value: string;
  readOnly: boolean;
  // The draft is still streaming in (aria-busy).
  busy: boolean;
  editorRef: Ref<HTMLTextAreaElement>;
  describedBy?: string;
  onInput(text: string): void;
  onEscape(): void;
  // A copy event from the editor (the clipboard fallback, W11).
  onCopy?(event: ClipboardEvent): void;
  // The draft card: in the tab the editor's box ends where this card's Copy row ends at the
  // viewport's bottom edge (finish verdict 1, R1; UI-SPEC A16).
  fitWithin?: RefObject<HTMLElement | null>;
};

// The tab layout (UI-SPEC §7): the fit applies there only; the panel keeps W11's sizes.
const TAB_LAYOUT = '(min-width: 900px)';

// The editor's fitted height in the tab, or null (draft-fit.ts). It measures as if the page were at
// its top, so scrolling never moves it, and again whenever the page, the card or the record above
// it changes size. A resize runs the measure in the next frame, so the fit it applies is never a
// size change inside the observer's own callback.
function useTabFit(
  box: RefObject<HTMLDivElement | null>,
  area: RefObject<HTMLTextAreaElement | null>,
  card: RefObject<HTMLElement | null> | undefined,
): number | null {
  const [fit, setFit] = useState<number | null>(null);
  useLayoutEffect(() => {
    const within = card?.current ?? null;
    const own = box.current;
    if (within === null || own === null) return;
    const tab = window.matchMedia(TAB_LAYOUT);
    const px = (value: string) => Number.parseFloat(value);
    const measure = () => {
      const editor = area.current;
      if (!tab.matches || editor === null) {
        setFit(null);
        return;
      }
      const at = own.getBoundingClientRect();
      const style = getComputedStyle(editor);
      const viewport = document.documentElement.clientHeight;
      setFit(
        fitEditorHeight({
          viewport,
          editorTop: at.top + window.scrollY,
          tail: within.getBoundingClientRect().bottom - at.bottom,
          cap: Math.min(0.6 * viewport, 480),
          fontSize: px(style.fontSize),
          lineHeight: px(style.lineHeight),
          paddingTop: px(style.paddingTop),
          paddingBottom: px(style.paddingBottom),
          borderTop: px(style.borderTopWidth),
          borderBottom: px(style.borderBottomWidth),
        }),
      );
    };
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(later);
    for (const element of [document.body, ...(within.parentElement?.children ?? [within])]) {
      observer.observe(element);
    }
    window.addEventListener('resize', later);
    tab.addEventListener('change', later);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', later);
      tab.removeEventListener('change', later);
    };
  }, [box, area, card]);
  return fit;
}

type Piece = { key: string; text: string; mark: boolean };

// The text cut at each placeholder, so the backdrop can mark them.
export function placeholderPieces(text: string): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  for (const match of text.matchAll(new RegExp(PLACEHOLDER_PATTERN.source, 'g'))) {
    const start = match.index ?? 0;
    if (start > from) pieces.push({ key: `t${from}`, text: text.slice(from, start), mark: false });
    pieces.push({ key: `m${start}`, text: match[0], mark: true });
    from = start + match[0].length;
  }
  if (from < text.length) pieces.push({ key: `t${from}`, text: text.slice(from), mark: false });
  return pieces;
}

// The marks drawn as text: the editor's backdrop and the fixture's plain draft both use it.
export function MarkedText({ text }: { text: string }) {
  return (
    <>
      {placeholderPieces(text).map((piece) =>
        piece.mark ? (
          <mark key={piece.key} class="draft-mark">
            {piece.text}
          </mark>
        ) : (
          piece.text
        ),
      )}
    </>
  );
}

export function DraftEditor({
  value,
  readOnly,
  busy,
  editorRef,
  describedBy,
  onInput,
  onEscape,
  onCopy,
  fitWithin,
}: DraftEditorProps) {
  const backdrop = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLTextAreaElement | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const fit = useTabFit(box, own, fitWithin);

  // The backdrop follows the textarea's scroll, so the marks stay under their words.
  function follow() {
    const area = own.current;
    const behind = backdrop.current;
    if (area === null || behind === null) return;
    behind.scrollTop = area.scrollTop;
    behind.scrollLeft = area.scrollLeft;
  }
  useLayoutEffect(follow, [value]);

  return (
    <div
      ref={box}
      class="draft-editor-box"
      data-fit={fit === null ? undefined : ''}
      style={fit === null ? undefined : { '--draft-fit': `${fit}px` }}
    >
      <div ref={backdrop} class="draft-backdrop" aria-hidden="true">
        <MarkedText text={value} />
        {/* A last line break keeps its line, as it does in the textarea. */}
        {'​'}
      </div>
      <textarea
        ref={(element) => {
          own.current = element;
          if (typeof editorRef === 'function') editorRef(element);
          else if (editorRef !== null && editorRef !== undefined) editorRef.current = element;
        }}
        class="draft-editor"
        aria-label="Draft reply"
        aria-describedby={describedBy}
        value={value}
        readOnly={readOnly}
        aria-readonly={readOnly ? 'true' : undefined}
        aria-busy={busy ? 'true' : undefined}
        // Never spellchecked: Chrome's Enhanced spell check sends a field's text to Google, and a
        // draft carries the customer's name and order (code review B WR-03).
        spellcheck={false}
        onInput={(event) => onInput(event.currentTarget.value)}
        onScroll={follow}
        onCopy={onCopy}
        onKeyDown={(event) => {
          // Esc leaves the editor for the card, where the letter keys work (§15.1).
          if (event.key === 'Escape') {
            event.preventDefault();
            onEscape();
          }
        }}
      />
    </div>
  );
}
