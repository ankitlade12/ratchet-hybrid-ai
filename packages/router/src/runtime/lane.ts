export const TRIAGE_WATCHDOG_MS = 20000;

export function createDeviceLane() {
  return {
    acquire: async (_cls: 'foreground' | 'background'): Promise<() => void> => () => {},
    busy: () => false,
    zombie: () => false,
    markZombie: (_call: Promise<unknown>) => {},
  };
}
