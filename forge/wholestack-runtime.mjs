import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = process.env.JARGONAUT_WHOLESTACK_ROOT;

// The broker and witness APIs are synchronous. Node's module cache reuses the real
// backend across calls, while pure queries remain usable without the private SDKs.
function loadPackage(name, bundledEntry, requiredExports) {
  const entry = root === undefined ? bundledEntry : path.resolve(root, 'packages', name, 'dist', 'index.js');
  try {
    const backend = require(entry);
    for (const key of requiredExports) {
      if (typeof backend[key] !== 'function') throw new Error(`WholeStack ${name} at ${entry} does not export ${key}.`);
    }
    return backend;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' && error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    throw new Error(`Staged Forge requires the WholeStack ${name} package at ${entry}.`, { cause: error });
  }
}

export const loadVolitionSdk = () => loadPackage('volition-sdk', '../vendor/@wholestack/forge-runtime/volition.mjs', ['Volition']);
export const loadShipGateEngine = () => loadPackage('shipgate-engine', '../vendor/@wholestack/forge-runtime/shipgate.mjs', [
  'artifactHashOfFiles', 'bindEvidenceToArtifact', 'buildProofBundle', 'evaluateShipWithEvidence',
]);
