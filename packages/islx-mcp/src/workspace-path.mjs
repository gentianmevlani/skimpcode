import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

// Check the closest existing ancestor, too. A missing leaf under an outward
// symlink must not be mistaken for a workspace-local file.
export function canonicalPath(path) {
  let current = resolve(path);
  const missing = [];
  while (!lstatSync(current, { throwIfNoEntry: false })) {
    const parent = dirname(current);
    if (parent === current) throw new Error('Cannot resolve workspace path.');
    missing.push(basename(current));
    current = parent;
  }
  return join(realpathSync(current), ...missing.reverse());
}

export function workspacePath(root, path) {
  const target = canonicalPath(resolve(root, path));
  const rel = relative(canonicalPath(root), target);
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error('Path outside the MCP workspace.');
  }
  return target;
}
