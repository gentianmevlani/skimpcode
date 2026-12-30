// Compiler results and native reports cross a trusted in-process boundary.
// Provider errors with identical JSON fields cannot stand in for either.
// Each issuer owns its own map. Keep digests only and consume once.
import { digest } from './edit-versions.mjs';
import { physicalWorkspaceBinding } from './flow-authority.mjs';

function fingerprint(root, result, edits = []) {
  const binding = physicalWorkspaceBinding(root);
  if (!binding) return null;
  const versions = edits.map(({ path, before, after }) => [path, digest(before), digest(after)]);
  return digest(JSON.stringify([binding, result, versions]));
}

export function rejectionTracker() {
  const results = new WeakMap();
  return {
    remember(root, result, edits) {
      results.set(result, fingerprint(root, result, edits));
      return result;
    },
    consume(root, result, edits) {
      const expected = results.get(result);
      if (!expected) return false;
      results.delete(result);
      try {
        return expected === fingerprint(root, result, edits);
      } catch {
        return false;
      }
    },
  };
}
