// S7, Privacy (04-UI-SPEC §14, plan 04-07): after "This build", a card that says what the privacy
// page holds and leads to it. The page is a Read surface of its own at /app/privacy, so this is a
// link with the panel hint kept (§7), a text button as "Change team policy" is, and no tab opens.
import { useId } from 'preact/hooks';
import { menuLinks, type StripSurface } from '../workspace/strip-items.ts';

export const PRIVACY_LINE = 'What Ratchet stores where, who can read it and how long it stays.';
export const PRIVACY_LINK = 'Read the privacy page';

export function PrivacySection({ surface }: { surface: StripSurface }) {
  const titleId = useId();
  const href =
    menuLinks('settings', surface).find((link) => link.page === 'privacy')?.href ?? '/app/privacy';
  return (
    <section class="card settings-section" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        Privacy
      </h2>
      <p class="settings-line">{PRIVACY_LINE}</p>
      <p class="settings-actions">
        <a class="text-button" href={href}>
          {PRIVACY_LINK}
        </a>
      </p>
    </section>
  );
}
