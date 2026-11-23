import type { Browser } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { ICONS, main, provenanceFor } from '../../scripts/gen-icons.ts';

// gen-icons tells the truth about each raster (finish review U2; code review B WR-15): its
// provenance names the renderer that drew it, the qlmanage fallback runs only when Chrome can't
// start, and favicon.svg is written only once the PNGs are drawn, so a failed run leaves the set as
// it was. main() runs here with stand-ins for Chrome, qlmanage and the file writes: no browser
// starts and no file changes.

type Drawn = { path: string; provenance: string };
const ICON = ICONS[0] ?? { path: 'apps/web/public/favicon-32.png', size: 32 };
const quiet = () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
};

describe('gen-icons says how each raster was drawn', () => {
  it('a Chrome raster names headless Chrome; a qlmanage raster names Quick Look and its ground', () => {
    expect(provenanceFor(ICON, 'monogram', 'chrome')).toContain(
      'from that SVG in headless Chrome by Playwright.',
    );
    const quickLook = provenanceFor(ICON, 'monogram', 'qlmanage');
    expect(quickLook).toContain('from that SVG by macOS Quick Look (qlmanage), on an opaque white');
    expect(quickLook).not.toContain('Chrome');
  });

  it('falls back to qlmanage when Chrome can’t start, stamps its own provenance, then writes the favicon', async () => {
    quiet();
    const order: string[] = [];
    const drawn: Drawn[] = [];
    const code = await main([], {
      launch: async () => {
        throw new Error('Chrome is not installed');
      },
      quickLook: (jobs) => {
        order.push('drawn');
        drawn.push(...jobs.map(({ path, provenance }) => ({ path, provenance })));
        return jobs.map((job) => [job.path, Buffer.from('png')] as const);
      },
      write: (path) => {
        order.push(path);
      },
    });
    expect(code).toBe(0);
    expect(drawn).toHaveLength(ICONS.length);
    expect(drawn.every(({ provenance }) => provenance.includes('macOS Quick Look'))).toBe(true);
    // Drawn first, then each PNG written, then the favicon.
    expect(order).toEqual([
      'drawn',
      ...drawn.map(({ path }) => path),
      expect.stringMatching(/apps\/web\/public\/favicon\.svg$/),
    ]);
  });

  it('a failure once Chrome has started is no fallback: it exits 1 and writes nothing', async () => {
    quiet();
    const written: string[] = [];
    let quickLook = 0;
    let closed = false;
    const browser = {
      newPage: async () => {
        throw new Error('the page crashed');
      },
      close: async () => {
        closed = true;
      },
    } as unknown as Pick<Browser, 'newPage' | 'close'>;
    const code = await main([], {
      launch: async () => browser,
      quickLook: () => {
        quickLook += 1;
        return [];
      },
      write: (path) => {
        written.push(path);
      },
    });
    expect({ code, quickLook, written, closed }).toEqual({
      code: 1,
      quickLook: 0,
      written: [],
      closed: true,
    });
  });
});
