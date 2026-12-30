/**
 * Exact Structural Diffing & Replay Patch Application (`@islx/state-runtime`).
 *
 * Computes minimal deterministic structural diffs between JSON-normalized entity states
 * so unchanged entities remain untouched and every delta can be inspected and replayed bit-for-bit.
 */

import { cloneJsonValue, deepEqual } from './crypto.mjs';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function formatPath(keyPath) {
  if (!keyPath.length) return '$';
  return keyPath
    .map((segment, idx) => (typeof segment === 'number' ? `[${segment}]` : idx === 0 ? segment : `.${segment}`))
    .join('');
}

function diffRecursive(before, after, keyPath, ops) {
  if (deepEqual(before, after)) return;

  if (Array.isArray(before) && Array.isArray(after)) {
    const commonLen = Math.min(before.length, after.length);
    for (let i = 0; i < commonLen; i += 1) {
      diffRecursive(before[i], after[i], [...keyPath, i], ops);
    }
    if (after.length > before.length) {
      for (let i = before.length; i < after.length; i += 1) {
        const nextPath = [...keyPath, i];
        ops.push({
          op: 'array_push',
          path: formatPath(nextPath),
          keyPath: nextPath,
          value: cloneJsonValue(after[i]),
        });
      }
    } else if (after.length < before.length) {
      ops.push({
        op: 'array_truncate',
        path: formatPath(keyPath),
        keyPath: [...keyPath],
        prevLength: before.length,
        nextLength: after.length,
        removedValues: cloneJsonValue(before.slice(after.length)),
      });
    }
    return;
  }

  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    const sortedKeys = [...keys].sort();
    for (const key of sortedKeys) {
      const hasBefore = Object.hasOwn(before, key) && before[key] !== undefined;
      const hasAfter = Object.hasOwn(after, key) && after[key] !== undefined;
      const nextPath = [...keyPath, key];
      if (!hasBefore && hasAfter) {
        ops.push({
          op: 'add',
          path: formatPath(nextPath),
          keyPath: nextPath,
          value: cloneJsonValue(after[key]),
        });
      } else if (hasBefore && !hasAfter) {
        ops.push({
          op: 'remove',
          path: formatPath(nextPath),
          keyPath: nextPath,
          prevValue: cloneJsonValue(before[key]),
        });
      } else {
        diffRecursive(before[key], after[key], nextPath, ops);
      }
    }
    return;
  }

  ops.push({
    op: keyPath.length === 0 ? 'set_root' : 'replace',
    path: formatPath(keyPath),
    keyPath: [...keyPath],
    prevValue: cloneJsonValue(before),
    value: cloneJsonValue(after),
  });
}

/**
 * Compute exact structural diff between `before` and `after`.
 * Returns `{ changed: boolean, ops: StructuralDiffOp[] }`.
 */
export function computeStructuralDiff(before, after) {
  const normBefore = cloneJsonValue(before);
  const normAfter = cloneJsonValue(after);

  if (before === undefined && after === undefined) {
    return { changed: false, ops: [] };
  }
  if (before === undefined) {
    return {
      changed: true,
      ops: [{ op: 'set_root', path: '$', keyPath: [], prevValue: undefined, value: normAfter }],
    };
  }
  if (after === undefined) {
    return {
      changed: true,
      ops: [{ op: 'delete_root', path: '$', keyPath: [], prevValue: normBefore }],
    };
  }
  if (deepEqual(normBefore, normAfter)) {
    return { changed: false, ops: [] };
  }

  const ops = [];
  diffRecursive(normBefore, normAfter, [], ops);
  return { changed: ops.length > 0, ops };
}

function getContainer(root, keyPath) {
  let cursor = root;
  for (let i = 0; i < keyPath.length - 1; i += 1) {
    cursor = cursor[keyPath[i]];
    if (cursor === undefined || cursor === null) {
      throw new Error(`DIFF_APPLY_ERROR: Missing intermediate container at ${formatPath(keyPath.slice(0, i + 1))}`);
    }
  }
  return cursor;
}

/**
 * Deterministically apply a list of `StructuralDiffOp`s to `before`.
 */
export function applyStructuralDiff(before, ops) {
  if (!ops || ops.length === 0) return cloneJsonValue(before);
  let root = cloneJsonValue(before);

  for (const op of ops) {
    if (op.op === 'delete_root') {
      root = undefined;
      continue;
    }
    if (op.op === 'set_root' || op.keyPath.length === 0 && op.op === 'replace') {
      root = cloneJsonValue(op.value);
      continue;
    }
    if (op.op === 'array_truncate') {
      const target = op.keyPath.length === 0 ? root : getContainer(root, op.keyPath)[op.keyPath[op.keyPath.length - 1]];
      if (!Array.isArray(target)) {
        throw new Error(`DIFF_APPLY_ERROR: Expected array at ${op.path}`);
      }
      target.length = op.nextLength;
      continue;
    }
    const parent = getContainer(root, op.keyPath);
    const leaf = op.keyPath[op.keyPath.length - 1];
    if (op.op === 'add' || op.op === 'replace') {
      parent[leaf] = cloneJsonValue(op.value);
    } else if (op.op === 'remove') {
      delete parent[leaf];
    } else if (op.op === 'array_push') {
      if (!Array.isArray(parent)) {
        throw new Error(`DIFF_APPLY_ERROR: Expected array parent for ${op.path}`);
      }
      parent[leaf] = cloneJsonValue(op.value);
    } else {
      throw new Error(`DIFF_APPLY_ERROR: Unknown diff operation ${op.op}`);
    }
  }

  return root;
}
