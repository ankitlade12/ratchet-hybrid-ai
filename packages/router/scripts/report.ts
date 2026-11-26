// The replay report moved into the router (plan 05-01, D-07): packages/router/src/lab/report.ts,
// where the replay CLI, the README's evaluation and the browser lab share it. This file keeps
// every name the scripts and the tests import from here.
export { answeredLocally, wilson } from '../src/index.ts';
export * from '../src/lab/report.ts';
