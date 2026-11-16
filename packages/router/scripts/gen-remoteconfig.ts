// Writes remoteconfig.template.json at the repo root from the policy schema (D-24). The file is
// generated and never hand-edited; template.test.ts fails when the two disagree, and the
// remoteconfig predeploy runs that test before every deploy.
//   npm run gen:remoteconfig -w packages/router   (also formats the file with Biome)
import { writeFileSync } from 'node:fs';
import { buildTemplate } from '../src/remoteconfig-template.ts';

const template = buildTemplate();
writeFileSync(
  new URL('../../../remoteconfig.template.json', import.meta.url),
  `${JSON.stringify(template, null, 2)}\n`,
);
const count = Object.keys(template.parameters).length;
console.log(`gen-remoteconfig: wrote remoteconfig.template.json with ${count} parameters`);
