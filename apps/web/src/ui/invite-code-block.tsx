// InviteCodeBlock (04-UI-SPEC §9, T6): the team page's memorable moment, the code in a sunken
// record box at the heading size in four groups ("7K3M-9QX2-WD4R-JH8N"), never wrapped, selected
// whole by a click. Below it, the expiry line the caller passes, then "Copy code" and "Copy link".
// The clipboard is written synchronously inside the click; "Copied" with its check shows for
// 2,000 ms. When the clipboard refuses, the code (or the link, shown for this) is selected for a
// manual copy with "Press ⌘C to copy it." (03's clipboard fallback).
import type { ComponentChildren, Ref } from 'preact';
import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { isMac } from '../platform/keyboard.ts';
import { formatInviteCode, inviteLink } from '../team/invite-code.ts';
import {
  COPIED,
  COPY_CODE,
  COPY_CODE_NAME,
  COPY_LINK,
  COPY_LINK_NAME,
  copyByHand,
} from '../team/team-text.ts';
import './controls.css';

export const COPIED_MS = 2_000;

export type InviteCodeBlockProps = {
  code: string;
  // The expiry line.
  children?: ComponentChildren;
  // "Copy code", which takes focus after a new invite (§16).
  copyCodeRef?: Ref<HTMLButtonElement>;
  // Where the page's clipboard writes; navigator.clipboard unless a test passes its own.
  clipboard?: Pick<Clipboard, 'writeText'>;
};

type Copy = 'code' | 'link';

function CheckGlyph() {
  return (
    <svg class="copied-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M2 6.5 4.75 9.25 10 3.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="square"
      />
    </svg>
  );
}

// The link may break after its separators, never inside a word.
function breakable(link: string) {
  return link.split(/(?<=[/?=])/).map((part, index) => (
    <Fragment key={part + String(index)}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

function selectContents(element: HTMLElement | null): void {
  if (element === null) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function InviteCodeBlock({ code, children, copyCodeRef, clipboard }: InviteCodeBlockProps) {
  const [copied, setCopied] = useState<Copy | null>(null);
  const [manual, setManual] = useState<Copy | null>(null);
  const codeText = useRef<HTMLSpanElement>(null);
  const linkText = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // A new code starts clean.
  useEffect(() => {
    setCopied(null);
    setManual(null);
  }, [code]);
  // The manual fallback's text is on screen: select it.
  useEffect(() => {
    if (manual !== null) selectContents((manual === 'code' ? codeText : linkText).current);
  }, [manual]);

  const shown = formatInviteCode(code);
  const link = inviteLink(code);

  function copy(kind: Copy): void {
    const text = kind === 'code' ? shown : link;
    let writing: Promise<void>;
    // Before any await: Chrome lets a page write the clipboard only within the click.
    try {
      writing = (clipboard ?? navigator.clipboard).writeText(text);
    } catch (error) {
      writing = Promise.reject(error);
    }
    writing.then(
      () => {
        setManual(null);
        setCopied(kind);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(null), COPIED_MS);
      },
      () => {
        setCopied(null);
        setManual(kind);
      },
    );
  }

  return (
    <div class="invite-code">
      <p class="invite-code-box">
        <span ref={codeText} class="invite-code-value" translate={false}>
          {shown}
        </span>
      </p>
      {children}
      <div class="invite-code-actions">
        <button
          ref={copyCodeRef}
          type="button"
          class="button button-secondary"
          aria-label={copied === 'code' ? undefined : COPY_CODE_NAME}
          onClick={() => copy('code')}
        >
          {copied === 'code' ? (
            <>
              <CheckGlyph />
              {COPIED}
            </>
          ) : (
            COPY_CODE
          )}
        </button>
        <button
          type="button"
          class="button button-secondary"
          aria-label={copied === 'link' ? undefined : COPY_LINK_NAME}
          onClick={() => copy('link')}
        >
          {copied === 'link' ? (
            <>
              <CheckGlyph />
              {COPIED}
            </>
          ) : (
            COPY_LINK
          )}
        </button>
      </div>
      {manual === 'link' && (
        <p class="invite-code-link">
          <span ref={linkText} translate={false}>
            {breakable(link)}
          </span>
        </p>
      )}
      {manual !== null && (
        <p class="invite-code-manual" role="status">
          {copyByHand(isMac())}
        </p>
      )}
    </div>
  );
}
