// RED stub: the contract only; plan 03-04 Task 1 implements it.
export type TrustNumbers = {
  a: number;
  d: number;
  n: number;
  low: number;
  high: number;
  bound: number;
  upper: number;
  point: number;
  trusted: boolean;
  k: number;
  k0: number;
  rate: number | null;
};

export function straightMatchesNeeded(_a: number, _d: number, _tau: number): number {
  return 0;
}

export function trustNumbers(
  _snapshot: { n: number; agree: number; bound: number },
  _tau: number,
  _window: number,
): TrustNumbers {
  return {
    a: 0,
    d: 0,
    n: 0,
    low: 0,
    high: 0,
    bound: 0,
    upper: 0,
    point: 0,
    trusted: false,
    k: 0,
    k0: 0,
    rate: null,
  };
}
