// D3, the count record (04-UI-SPEC §11 D3, PRIV-03): the range's open entry. Its title is the
// reviewed count over the range's span, then how the reviews finalized, then two columns at every
// width, "Who answered" beside "Where the text went", so "answered on device" always sits beside
// "never left the device". Each column is a thin bar (§10.2) over its lines: the arm's dot, its count
// with its label and percent, or "{Label}: observed 0 in {reviewed}" for a zero arm; below 10
// reviewed tickets, fractions and no percent. Words come from dashboard-text.ts; this only draws.
import type { RangeAggregate } from '@ratchet/router';
import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import { SegmentedBar } from '../ui/charts/segmented-bar.tsx';
import { TermHelp } from '../workspace/term-help.tsx';
import {
  ARM_LABELS,
  type ArmLine,
  afterReviewLine,
  armLine,
  finalizationLine,
  NEVER_LEFT_HELP,
  noAnswerLine,
  onItsOwnLine,
  PRIVACY_LINK,
  reviewedTitle,
  WHERE_TEXT_WENT,
  WHO_ANSWERED,
} from './dashboard-text.ts';

export type CountRecordProps = {
  range: RangeAggregate;
  // "Nov 16 – 22".
  span: string;
  privacyHref: string;
};

function Arm({
  arm,
  line,
  help,
}: {
  arm: 'device' | 'cloud';
  line: ArmLine;
  help?: ComponentChildren;
}) {
  return (
    <li class={`arm-line is-${arm}${line.kind === 'zero' ? ' is-zero' : ''}`}>
      <span class="arm-dot" aria-hidden="true" />
      {line.kind === 'zero' ? (
        <span class="arm-zero">
          {line.text}
          {help}
        </span>
      ) : (
        <span class="arm-text">
          <span class="arm-count">{line.count}</span>{' '}
          <span class="arm-label">
            {line.label}
            {line.share !== null && <span class="arm-share"> · {line.share}</span>}
            {help}
          </span>
        </span>
      )}
    </li>
  );
}

export function CountRecord({ range, span, privacyHref }: CountRecordProps) {
  const titleId = useId();
  const { reviewed, answered, text } = range;
  const own = onItsOwnLine(answered.onItsOwn, answered.unverified);
  const none = noAnswerLine(answered.none);
  const after = afterReviewLine(range.after);
  return (
    <section class="card count-record" aria-labelledby={titleId}>
      <div class="count-record-head">
        <h2 id={titleId} class="card-title">
          {reviewedTitle(reviewed)}
        </h2>
        <p class="count-record-span">{span}</p>
      </div>
      <p class="count-record-final">{finalizationLine(range.finalized)}</p>
      <div class="count-record-columns">
        <div class="count-record-column">
          <h3 class="count-record-heading">{WHO_ANSWERED}</h3>
          <SegmentedBar
            parts={[
              { arm: 'device', value: answered.onDevice },
              { arm: 'cloud', value: answered.cloud },
              { arm: 'rest', value: answered.none },
            ]}
          />
          <ul class="arm-lines">
            <Arm arm="device" line={armLine(answered.onDevice, reviewed, ARM_LABELS.onDevice)} />
            <li class="arm-sub">
              <span>
                {own.own} · {own.unverified}
              </span>
              <TermHelp term="Unverified" />
            </li>
            <Arm arm="cloud" line={armLine(answered.cloud, reviewed, ARM_LABELS.cloud)} />
            {none !== null && <li class="arm-sub">{none}</li>}
          </ul>
        </div>
        <div class="count-record-column">
          <h3 class="count-record-heading">{WHERE_TEXT_WENT}</h3>
          <SegmentedBar
            parts={[
              { arm: 'device', value: text.neverLeft },
              { arm: 'cloud', value: text.sent },
            ]}
          />
          <ul class="arm-lines">
            <Arm
              arm="device"
              line={armLine(text.neverLeft, reviewed, ARM_LABELS.neverLeft)}
              help={<TermHelp entry={NEVER_LEFT_HELP} />}
            />
            <Arm arm="cloud" line={armLine(text.sent, reviewed, ARM_LABELS.sent)} />
          </ul>
        </div>
      </div>
      {/* The privacy link shares the "After review" line (04-UI-SPEC Amendment 1): one line in a tab,
          wrapping under it in the panel. */}
      <div class="count-record-foot">
        {after !== null && <p class="count-record-after">{after}</p>}
        <a class="text-button" href={privacyHref}>
          {PRIVACY_LINK}
        </a>
      </div>
    </section>
  );
}
