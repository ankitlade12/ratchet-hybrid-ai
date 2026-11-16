import type { Surface } from '../../platform/embed.ts';

export type Marker = { runId: string; at: number };
export type Markers = Partial<Record<Surface, Marker>>;

// What one page found before writing its own entry (D-15 check 1).
export type MarkersSeen = {
  sawTab: boolean;
  tabRunId: string | null;
  tabAgeMs: number | null;
  sawPanel: boolean;
  panelRunId: string | null;
  panelAgeMs: number | null;
};

// RED stub with spike 002's behavior: one marker, written by whichever surface loaded last.
export function summarizeMarkers(
  existing: unknown,
  surface: Surface,
  now: number,
  runId: string,
): { seen: MarkersSeen; markers: Markers } {
  const previous = existing as Marker | undefined;
  return {
    seen: {
      sawTab: previous !== undefined,
      tabRunId: previous?.runId ?? null,
      tabAgeMs: previous ? now - previous.at : null,
      sawPanel: false,
      panelRunId: null,
      panelAgeMs: null,
    },
    markers: { [surface]: { runId, at: now } },
  };
}
