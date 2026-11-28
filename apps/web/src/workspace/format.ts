// Every number and count the Workspace prints goes through here, so each formats one way (UI-SPEC
// §17.4, §17.5): en-US digits with thousands separators, singular and plural forms, the zero rule,
// floored percentages, whole seconds, and times from Intl.DateTimeFormat('en-US'). Pure: the time
// helpers take the current time as an argument. Fixture-safe: no imports.

const COUNT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const DATE_TIME = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
// Newer ICU data puts a narrow no-break space before AM and PM; one plain space everywhere keeps the
// strings the same in every browser and in tests.
const SPACES = /[  ]/g;

// "n=1,204".
export function formatCount(n: number): string {
  return COUNT.format(n);
}

// "1 check", "2 checks".
export function plural(n: number, one: string, many: string): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

// The zero rule: "observed 0 urgency raises in 1,204".
export function observedZero(things: string, n: number): string {
  return `observed 0 ${things} in ${formatCount(n)}`;
}

// A share floored to a whole percent: 0.8999 is "89%". The small offset keeps a share that is exactly
// a whole percent in decimal (0.29) from flooring one below it through binary rounding.
export function percentFloor(share: number): string {
  return `${Math.floor(share * 100 + 1e-9)}%`;
}

// The trust needed, with at most one decimal: "90%", "92.5%".
export function formatNeeded(tau: number): string {
  return `${Math.round(tau * 1000) / 10}%`;
}

// A duration as a whole number of seconds: "8 s".
export function formatSeconds(ms: number): string {
  return `${Math.round(ms / 1000)} s`;
}

const LATENCY = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

// A measured latency with one decimal: "11.4 s", "0.5 s" (§17.4).
export function formatLatency(ms: number): string {
  return `${LATENCY.format(ms / 1000)} s`;
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// The day, in the agent's own time zone: "Nov 25, 2026".
export function formatDay(at: number): string {
  return DAY.format(new Date(at));
}

// "10:42 AM" on the same day as now, "Nov 20, 10:42 AM" on another day.
export function formatTime(at: number, now: number): string {
  const when = new Date(at);
  const format = sameDay(when, new Date(now)) ? TIME : DATE_TIME;
  return format.format(when).replace(SPACES, ' ');
}

const MODEL_NAMES: ReadonlyMap<string, string> = new Map([
  ['gemini-3.8-flash', 'Gemini 3.8 Flash'],
  ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite'],
]);

// The display name of a pinned cloud model; any other ID reads "the cloud model".
export function modelDisplayName(id: string): string {
  return MODEL_NAMES.get(id) ?? 'the cloud model';
}
