// The primary action's fill: "Triage ticket", "Copy draft" and "Open the Workspace" on every surface
// (finish review W3). The user picks it at plan 03-14's checkpoint, with the mark:
// - graphite: ink, the recommendation. Buckram green means "on this device", and a green Copy
//   under a reply drafted in the cloud would read as the device;
// - buckram: the brand green, the look before the finish review.
// The mark and the device marks stay buckram either way. One line switches it, as MARK_VARIANT
// switches the mark: main.tsx stamps ACTION_VARIANT on <html data-action>, and tokens.css maps the
// stamp to --color-action. Node-importable: no DOM, no imports.

export type ActionVariant = 'graphite' | 'buckram';
export const ACTION_VARIANTS: readonly ActionVariant[] = ['graphite', 'buckram'];
// The primary action Ratchet ships.
export const ACTION_VARIANT: ActionVariant = 'graphite';
