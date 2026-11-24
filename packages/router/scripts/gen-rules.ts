// Rewrites the generated block of firestore.rules at the repo root from the counter schema and
// POLICY (D-16). Only the block between its markers is generated; the rest of the file is
// hand-written team logic. rules-gen.test.ts fails when the committed block and the generator's
// output differ, and the firestore predeploy runs the rules suite before every deploy.
//   npm run gen:rules -w packages/router
import { readFileSync, writeFileSync } from 'node:fs';
import { buildRulesBlock, replaceRulesBlock } from '../src/metrics/rules-block.ts';

const RULES = new URL('../../../firestore.rules', import.meta.url);
const before = readFileSync(RULES, 'utf8');
const after = replaceRulesBlock(before, buildRulesBlock());
if (after === before) {
  console.log('gen-rules: firestore.rules is up to date');
} else {
  writeFileSync(RULES, after);
  console.log('gen-rules: rewrote the generated block of firestore.rules');
}
