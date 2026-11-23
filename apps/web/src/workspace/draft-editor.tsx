// The draft editor (UI-SPEC W11 "Editor"; D-10, D-12): a real <textarea> labelled "Draft reply",
// never contenteditable, over an aria-hidden backdrop that mirrors its text with identical metrics.
// The textarea's own background is transparent, so each unfilled [placeholder] shows through in the
// caution field with a 1 px caution-mark underline while the textarea draws the text itself; the
// draft check lists each one by name, so colour is never the only signal. The backdrop scrolls with
// the textarea. Read-only while the draft streams; Esc hands focus back to the card. Fixture-safe:
// preact only, and the placeholder pattern from the draft check.
import type { Ref } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { PLACEHOLDER_PATTERN } from './draft-check.ts';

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
};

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
}: DraftEditorProps) {
  const backdrop = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLTextAreaElement | null>(null);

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
    <div class="draft-editor-box">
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
        spellcheck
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
