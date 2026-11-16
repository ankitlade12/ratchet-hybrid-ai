// Refuses every Node but 24.12 or later in the 24 line, the only one every tool here supports
// (D-03). engine-strict stops npm install and npm ci on a wrong Node, but not npm run, so verify runs
// this first. It stays plain JavaScript, with no newer syntax, so any Node can run it and be refused.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** @param {string} version */
export function isSupportedNode(version) {
  const [major, minor] = version.split('.').map(Number);
  return major === 24 && minor >= 12;
}

// process.argv[1] keeps the path as it was typed, symlinks included, while import.meta.url is the
// resolved file. Comparing them as written would skip the check, and pass, whenever the script is
// reached through a symlink, so both are compared as real paths. import.meta.main would do this, but
// older Nodes lack it, and those are the ones this must refuse.
function invokedDirectly() {
  try {
    return realpathSync(process.argv[1] || '') === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly() && !isSupportedNode(process.versions.node)) {
  console.error(
    `Node ${process.versions.node} is not supported here. Run: mise x -- npm run verify`,
  );
  process.exit(1);
}
