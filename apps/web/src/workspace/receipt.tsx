// The route receipt (WORK-06, D-21; UI-SPEC W7, W8): three facts on every answer, every word from
// receiptLines. Line 1 says who answered; line 2 where the text went, from the send ledger and the
// cloud events, never from the route or the SDK's reported source; line 3 trust with its n under
// the whisker (beside it in the tab), kept whole so it breaks only before a "·" (amendment A1), or
// why the cloud answered. A visually hidden paragraph reads the three lines
// as sentences, so the visible lines are aria-hidden while their "?" buttons stay focusable.
// "Explain this answer", a click on the receipt, or E opens tap-to-explain inline below it; on a
// cloud answer the practice meter follows. Text renders through Preact text nodes only.
// Fixture-safe: types from the router and the runtime, values only from dependency-free modules;
// with interactive false it holds no focusable control. With a runtime it reads the seeded state
// (D-26) through a lazy import, so the front door's fixtures never load the store, and says
// "seeded" on line 3, in the meter and in the explainer while the sample inbox's outcomes count.
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import type { SeededTrust } from '../app/seed-label.ts';
import { online } from '../platform/connectivity.ts';
import { reportFailure } from '../platform/errors.ts';
import { recordPolicy } from './explain-text.ts';
import { Explainer } from './explainer.tsx';
import { formatCount, formatNeeded } from './format.ts';
import { CATEGORY_LABELS, URGENCY_LABELS } from './labels.ts';
import { announce } from './live-regions.tsx';
import { PracticeMeter } from './practice-meter.tsx';
import { CAUTION_TAGS, receiptLines, receiptSentence } from './receipt-text.ts';
import { urgencyChip } from './record-text.ts';
import { TermHelp } from './term-help.tsx';
import { TrustWhisker } from './trust-whisker.tsx';
import { TrustWords } from './trust-words.tsx';
import type { WorkspaceView } from './view-model.ts';
import './receipt.css';

export type ReceiptProps = {
  view: WorkspaceView;
  runtime: Pick<
    WorkspaceRuntime,
    'adapterKind' | 'policy' | 'stores' | 'versionKeys' | 'availability' | 'clock' | 'db'
  > | null;
  explainerOpen: boolean;
  onToggleExplainer: () => void;
  interactive: boolean;
  // The practice meter follows a cloud answer; the front door's receipt-only example leaves it
  // out (UI-SPEC §24.2). Defaults to true.
  meter?: boolean;
  // Why triage trust last restarted, for the meter's n=0 line (W10, W18).
  resetCause?: string | null;
};

// A run of a line's visible text: plain ink, a calm tag or a caution tag.
type Segment = { key: string; text: string; tone: 'ink' | 'calm' | 'caution' };

function segmentsOf(text: string, tags: readonly string[]): Segment[] {
  const parts: Omit<Segment, 'key'>[] = text === '' ? [] : [{ text, tone: 'ink' }];
  for (const tag of tags) {
    if (parts.length > 0) parts.push({ text: ' · ', tone: 'ink' });
    parts.push({ text: tag, tone: CAUTION_TAGS.has(tag) ? 'caution' : 'calm' });
  }
  return parts.map((part, position) => ({ ...part, key: `${position}` }));
}

function Run({ segment }: { segment: Segment }) {
  if (segment.tone === 'ink') return <>{segment.text}</>;
  return (
    <span class={segment.tone === 'caution' ? 'receipt-tag is-caution' : 'receipt-tag'}>
      {segment.text}
    </span>
  );
}

// A line's visible words, aria-hidden because the hidden sentence reads them, with the line's "?"
// kept on the same line as the last word, so it never wraps onto a line of its own.
function Words({ segments, help }: { segments: Segment[]; help: ComponentChildren }) {
  const last = segments.at(-1);
  if (help === null || last === undefined) {
    return (
      <span aria-hidden="true">
        {segments.map((segment) => (
          <Run key={segment.key} segment={segment} />
        ))}
      </span>
    );
  }
  const cut = last.text.lastIndexOf(' ') + 1;
  const head = [...segments.slice(0, -1), { ...last, text: last.text.slice(0, cut) }];
  const tail = { ...last, key: 'tail', text: last.text.slice(cut) };
  return (
    <>
      <span aria-hidden="true">
        {head.map((segment) => (
          <Run key={segment.key} segment={segment} />
        ))}
      </span>
      <span class="receipt-keep">
        <span aria-hidden="true">
          <Run segment={tail} />
        </span>
        {help}
      </span>
    </>
  );
}

// The seeded state (D-26), read on mount and again whenever this ticket's trust changes, as the
// meter reads trust; null in fixture mode, with no sample inbox, or until it is read.
function useSeededTrust(runtime: ReceiptProps['runtime'], changed: unknown): SeededTrust | null {
  const [seeded, setSeeded] = useState<SeededTrust | null>(null);
  useEffect(() => {
    if (runtime === null) return;
    let current = true;
    import('../app/seed-label.ts')
      .then(({ readSeededTrust }) =>
        readSeededTrust(runtime.db, runtime.versionKeys, runtime.policy.snapshot().window),
      )
      .then(
        (next) => {
          if (current) setSeeded(next);
        },
        (error: unknown) => reportFailure('seeded trust read', error),
      );
    return () => {
      current = false;
    };
  }, [runtime, changed]);
  return seeded;
}

function Chevron() {
  return (
    <svg class="chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2.75 4.5 6 7.75 9.25 4.5" fill="none" stroke="currentColor" stroke-width="1.5" />
    </svg>
  );
}

export function Receipt({
  view,
  runtime,
  explainerOpen,
  onToggleExplainer,
  interactive,
  meter = true,
  resetCause = null,
}: ReceiptProps) {
  const live = interactive && runtime !== null;
  const explainerId = useId();
  const policy = recordPolicy(runtime?.policy.snapshot() ?? null);
  // Queued cloud work waits for the connection as it is now; a fixture uses its own record.
  const connected = live ? online.value : view.online;
  const seeded = useSeededTrust(runtime, view.trust.triage);
  const lines = receiptLines({
    view,
    policy,
    online: connected,
    adapterKind: runtime?.adapterKind ?? null,
    availability: runtime?.availability.value ?? null,
    seeded: seeded?.triage.seeded ?? 0,
  });
  const { line1, line2, line3 } = lines;
  const sentence = receiptSentence(lines);
  const values = {
    needed: formatNeeded(policy.tau),
    window: formatCount(policy.window),
    x: formatCount(Math.round(1 / policy.shadowRate)),
  };

  // UI-SPEC §15.4: one polite announcement per answer, once its chips are final. A reopened
  // ticket's answer (a reload, a row from Recent) was said when it came in, so it stays quiet, as a
  // reopened draft does (code review B IN-01).
  const answerAt = view.status === 'answered' ? (view.answer?.at ?? null) : null;
  const announced = useRef<number | null>(answerAt);
  useEffect(() => {
    if (!live || answerAt === null || announced.current === answerAt || view.shown === null) return;
    announced.current = answerAt;
    const urgency = urgencyChip(view)?.label ?? URGENCY_LABELS[view.shown.urgency];
    announce(
      `Triage ready: ${CATEGORY_LABELS[view.shown.category]}, urgency ${urgency}. ${sentence}`,
    );
  }, [live, answerAt]);

  // Esc closes the explainer while focus is in the ticket region; an open popover or picker
  // handles its own Esc first. One listener for the receipt's life reads the latest state, because
  // Preact runs effects after paint, and an Esc right after opening must not slip past.
  const latest = useRef({ open: explainerOpen, toggle: onToggleExplainer });
  latest.current = { open: explainerOpen, toggle: onToggleExplainer };
  useEffect(() => {
    if (!live) return;
    const onKey = (event: KeyboardEvent) => {
      if (!latest.current.open || event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-ticket-region]') == null) return;
      event.preventDefault();
      latest.current.toggle();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [live]);

  // Tap-to-explain for pointers: a click anywhere on the receipt outside a control, and not the
  // end of a text selection, toggles the explainer.
  function onReceiptClick(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('button, a, [popover]')) return;
    if ((globalThis.getSelection?.()?.toString() ?? '') !== '') return;
    onToggleExplainer();
  }

  const hasLine3 = line3.text !== '' || line3.tags.length > 0;
  const line3Help =
    line3.help === null ? null : (
      <TermHelp
        term={
          line3.help === 'trust' ? 'Trust' : line3.help === 'seeded' ? 'Seeded trust' : 'Unverified'
        }
        values={values}
        interactive={live}
      />
    );
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut only; the keyboard path is the "Explain this answer" button and E */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the button below and E carry the same action */}
      <div
        class={live ? 'receipt is-interactive' : 'receipt'}
        onClick={live ? onReceiptClick : undefined}
      >
        <p class="visually-hidden">{sentence}</p>
        <p
          class={`receipt-line receipt-who${line1.dot === null ? '' : ` is-${line1.dot}`}`}
          aria-hidden="true"
        >
          <span class="receipt-dot" />
          {line1.text}
        </p>
        <p class="receipt-line receipt-where">
          <Words
            segments={segmentsOf(line2.text, [])}
            help={
              line2.help === 'double-check' ? (
                <TermHelp term="Cloud double-check" values={values} interactive={live} />
              ) : null
            }
          />
        </p>
        {hasLine3 && (
          <p class="receipt-line receipt-trust">
            {line3.whisker !== null && (
              <TrustWhisker numbers={line3.whisker} tau={policy.tau} size="receipt" />
            )}
            <span class="receipt-trust-words">
              {line3.whisker !== null ? (
                <TrustWords
                  text={line3.text}
                  tags={line3.tags.map((tag) => ({
                    text: tag,
                    tone: CAUTION_TAGS.has(tag) ? 'caution' : 'calm',
                  }))}
                  help={line3Help}
                />
              ) : (
                <Words segments={segmentsOf(line3.text, line3.tags)} help={line3Help} />
              )}
            </span>
          </p>
        )}
        {live && (
          <button
            type="button"
            class="text-button receipt-explain"
            aria-expanded={explainerOpen ? 'true' : 'false'}
            // Only while the explainer is there to name (code review B IN-09).
            aria-controls={explainerOpen ? explainerId : undefined}
            onClick={onToggleExplainer}
          >
            Explain this answer
            <Chevron />
          </button>
        )}
      </div>
      {explainerOpen && (
        <Explainer
          id={explainerId}
          view={view}
          runtime={runtime}
          policy={policy}
          online={connected}
          seeded={seeded === null ? null : { ...seeded.triage, device: seeded.device }}
        />
      )}
      {meter && view.answer?.source === 'in_cloud' && (
        <PracticeMeter
          view={view}
          runtime={runtime}
          snapshot={view.trust.triage ?? view.trustAtRouting}
          interactive={interactive}
          resetCause={resetCause}
          seeded={seeded?.triage.seeded ?? 0}
        />
      )}
    </>
  );
}
