// The one formatter every figure goes through (plan 05-01, D-15, 05-UI-SPEC §19.4, §19.5). The README's
// evaluation section and the browser lab print their numbers with these functions only, so a number
// reads the same digit for digit on both. Pure; no locale beyond the one fixed here (en-US).
const COUNT = new Intl.NumberFormat('en-US');

// Whole numbers with thousands separators: "1,204".
export function formatCount(n: number): string {
  return COUNT.format(n);
}

// "1 example", "300 examples": a count with its word, the count formatted as above.
export function plural(n: number, one: string, many: string): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

// A share k of n as the lab prints it: one decimal ("95.8%"), the report core's own rounding; never
// "100.0%" below a full share (it reads 99.9%) nor "0.0%" above zero (0.1%); a zero count reads
// "observed 0 in n"; and below ten tickets the count itself ("4 of 5"), because a percent of a handful
// claims more than it knows. An empty n has no percentage at all.
export function formatPercent(k: number, n: number): string {
  if (k === 0) return `observed 0 in ${formatCount(n)}`;
  if (n < 10) return `${formatCount(k)} of ${formatCount(n)}`;
  return `${endText(k / n)}%`;
}

// One interval end at one decimal. A bound that is not exactly 0 or 1 never prints as the edge.
function endText(share: number): string {
  const text = (100 * share).toFixed(1);
  if (share < 1 && text === '100.0') return '99.9';
  if (share > 0 && text === '0.0') return '0.1';
  return text;
}

// A Wilson interval as the likely range: "likely 91.6–98.0%".
export function formatInterval(ci: readonly [number, number]): string {
  return `likely ${endText(ci[0])}–${endText(ci[1])}%`;
}

// Milliseconds as seconds to the digits asked for: recorded figures take two ("6.99 s", the README's
// digits), a live figure one ("3.4 s").
export function formatSeconds(ms: number, digits: number): string {
  return `${(ms / 1000).toFixed(digits)} s`;
}

// Integer micro-USD as dollars (04-UI-SPEC §18.4): twelve dollars forty, six cents, "less than one
// cent" under half a cent, and zero at zero. A cost is never negative here; callers phrase a
// difference's sign themselves. Rounded to cents only here, so sums stay whole micro-USD until they
// are printed.
export function formatUsdMicro(micro: number): string {
  if (micro <= 0) return '$0';
  const cents = Math.floor((micro + 5_000) / 10_000);
  if (cents === 0) return 'less than $0.01';
  return `$${formatCount(Math.floor(cents / 100))}.${String(cents % 100).padStart(2, '0')}`;
}
