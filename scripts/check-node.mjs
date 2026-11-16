// RED stub: the old state. engine-strict stops npm install and npm ci on a wrong Node, but nothing
// stops npm run, so every version passes and nothing is refused.

/** @param {string} _version */
export function isSupportedNode(_version) {
  return true;
}
