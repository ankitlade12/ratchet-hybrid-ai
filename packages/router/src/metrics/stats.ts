// The share and interval definitions the replay report and the team dashboard share (D-24): the
// local share's rule and the 95% Wilson interval. Plan 04-02 moved both here unchanged from
// packages/router/scripts/report.ts, which re-exports them, so the lab's reports and the live
// dashboard count "answered locally" and draw intervals one way.
import type { Route, Source } from '../ports.ts';

// The 95% Wilson score interval (research code example, standard formula). Its bounds are exactly
// 0 at k = 0 and exactly 1 at k = n, so rounding never moves them.
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (!Number.isInteger(k) || !Number.isInteger(n) || k < 0 || k > n)
    throw new RangeError(`wilson: counts must be integers with 0 <= k <= n, got ${k} of ${n}`);
  if (n === 0) return [0, 1];
  const share = k / n;
  const z2 = z * z;
  const centre = share + z2 / (2 * n);
  const half = z * Math.sqrt((share * (1 - share)) / n + z2 / (4 * n * n));
  const scale = 1 + z2 / n;
  return [k === 0 ? 0 : (centre - half) / scale, k === n ? 1 : (centre + half) / scale];
}

// The local share's rule: a verified answer on the local route from Nano or the example vote, so
// the ticket's text stayed on the device.
export function answeredLocally(answer: {
  route: Route | null;
  source: Source | 'vote' | 'none';
  verified: boolean;
}): boolean {
  return (
    answer.route === 'local' &&
    answer.verified &&
    (answer.source === 'on_device' || answer.source === 'vote')
  );
}
