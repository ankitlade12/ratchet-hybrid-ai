// The trust sentence beside a whisker (UI-SPEC W7c, W11; amendment A1): the trust with its n as one
// unit, then each tag as "· tag", each unit kept whole, so a narrow line breaks only before a "·",
// never after it, and never inside "96% (n=180)" or "learning (n=0)". The words are aria-hidden,
// because the card's hidden sentence reads them; the line's one "?" rides in the last unit, so it
// never wraps onto a line of its own. Text renders as text nodes only. Fixture-safe: no imports
// beyond Preact.
import { type ComponentChildren, Fragment } from 'preact';

export type TrustTag = { text: string; tone: 'calm' | 'caution' };

export type TrustWordsProps = {
  // "trusted 96% (n=180)", "practicing: 84% of 90% (n=13)", "Nano’s drafts: learning (n=4)".
  text: string;
  tags: readonly TrustTag[];
  help: ComponentChildren;
};

type Unit = { key: string; lead: string; text: string; tone: 'ink' | TrustTag['tone'] };

export function trustUnits(text: string, tags: readonly TrustTag[]): Unit[] {
  const units: Unit[] = [];
  if (text !== '') units.push({ key: 'trust', lead: '', text, tone: 'ink' });
  tags.forEach((tag, index) => {
    units.push({ key: `tag-${index}`, lead: units.length === 0 ? '' : '· ', ...tag });
  });
  return units;
}

export function TrustWords({ text, tags, help }: TrustWordsProps) {
  const units = trustUnits(text, tags);
  return (
    <>
      {units.map((unit, index) => (
        <Fragment key={unit.key}>
          {index > 0 && ' '}
          <span class="receipt-unit">
            <span aria-hidden="true">
              {unit.lead}
              {unit.tone === 'ink' ? (
                unit.text
              ) : (
                <span class={unit.tone === 'caution' ? 'receipt-tag is-caution' : 'receipt-tag'}>
                  {unit.text}
                </span>
              )}
            </span>
            {index === units.length - 1 && help}
          </span>
        </Fragment>
      ))}
    </>
  );
}
