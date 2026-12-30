/**
 * Entity Dependency DAG with Cycle Rejection & Topological Invalidation (`@islx/state-runtime`).
 */

export function parseEntityRef(ref, label = 'entity') {
  let entityType;
  let entityId;
  if (Array.isArray(ref) && ref.length === 2) {
    [entityType, entityId] = ref;
  } else if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
    entityType = ref.entityType;
    entityId = ref.entityId;
  } else {
    throw new TypeError(`INVALID_ENTITY_REF: ${label} must be [entityType, entityId]`);
  }
  if (typeof entityType !== 'string' || !entityType.trim() || typeof entityId !== 'string' || !entityId.trim()) {
    throw new TypeError(`INVALID_ENTITY_REF: ${label} entityType and entityId must be non-empty strings`);
  }
  if (entityType.includes(':')) {
    throw new TypeError(`INVALID_ENTITY_REF: ${label} entityType cannot contain ":"`);
  }
  return {
    entityType: entityType.trim(),
    entityId: entityId.trim(),
    key: `${entityType.trim()}:${entityId.trim()}`,
  };
}

export function splitEntityKey(key) {
  const idx = key.indexOf(':');
  if (idx <= 0 || idx === key.length - 1) {
    throw new Error(`INVALID_ENTITY_KEY: ${key}`);
  }
  return {
    entityType: key.slice(0, idx),
    entityId: key.slice(idx + 1),
    key,
  };
}

export class EntityDependencyGraph {
  /** @type {Map<string, Set<string>>} */
  #forward = new Map();
  /** @type {Map<string, Set<string>>} */
  #reverse = new Map();

  clear() {
    this.#forward.clear();
    this.#reverse.clear();
  }

  clone() {
    const copy = new EntityDependencyGraph();
    for (const [fromKey, targets] of this.#forward.entries()) {
      for (const toKey of targets) {
        copy.addEdgeByKeys(fromKey, toKey);
      }
    }
    return copy;
  }

  hasEdge(fromKey, toKey) {
    return this.#forward.get(fromKey)?.has(toKey) ?? false;
  }

  /**
   * Check whether `targetKey` is reachable from `startKey` via directed edges.
   */
  isReachable(startKey, targetKey) {
    if (startKey === targetKey) return true;
    const visited = new Set([startKey]);
    const stack = [startKey];
    while (stack.length > 0) {
      const current = stack.pop();
      const neighbors = this.#forward.get(current);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (next === targetKey) return true;
        if (!visited.has(next)) {
          visited.add(next);
          stack.push(next);
        }
      }
    }
    return false;
  }

  addEdgeByKeys(fromKey, toKey) {
    if (fromKey === toKey || this.isReachable(toKey, fromKey)) {
      const err = new Error(
        `DEPENDENCY_CYCLE_DETECTED: Adding dependency ${fromKey} -> ${toKey} creates a cycle`,
      );
      err.code = 'DEPENDENCY_CYCLE_DETECTED';
      throw err;
    }
    if (!this.#forward.has(fromKey)) this.#forward.set(fromKey, new Set());
    if (!this.#reverse.has(toKey)) this.#reverse.set(toKey, new Set());
    const alreadyExists = this.#forward.get(fromKey).has(toKey);
    this.#forward.get(fromKey).add(toKey);
    this.#reverse.get(toKey).add(fromKey);
    return { added: !alreadyExists, fromKey, toKey };
  }

  registerDependency({ fromEntity, toEntity }) {
    const fromRef = parseEntityRef(fromEntity, 'fromEntity');
    const toRef = parseEntityRef(toEntity, 'toEntity');
    const result = this.addEdgeByKeys(fromRef.key, toRef.key);
    return {
      ...result,
      fromEntity: [fromRef.entityType, fromRef.entityId],
      toEntity: [toRef.entityType, toRef.entityId],
    };
  }

  /**
   * Compute all transitive downstream dependents of `sourceKeys` in deterministic topological order.
   * Excludes `sourceKeys` themselves (unless reachable from another changed node and excluded via `excludeKeys`).
   */
  getTopologicalDependents(sourceKeys, excludeKeys = new Set()) {
    const reachable = new Set();
    const queue = [];
    for (const src of sourceKeys) {
      const neighbors = this.#forward.get(src);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (!reachable.has(next)) {
          reachable.add(next);
          queue.push(next);
        }
      }
    }
    while (queue.length > 0) {
      const curr = queue.shift();
      const neighbors = this.#forward.get(curr);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (!reachable.has(next)) {
          reachable.add(next);
          queue.push(next);
        }
      }
    }

    if (reachable.size === 0) return [];

    // Kahn's algorithm on the induced subgraph of `reachable` nodes
    const inDegree = new Map();
    for (const node of reachable) {
      let deg = 0;
      const parents = this.#reverse.get(node);
      if (parents) {
        for (const p of parents) {
          if (reachable.has(p)) deg += 1;
        }
      }
      inDegree.set(node, deg);
    }

    const ready = [...reachable].filter((n) => inDegree.get(n) === 0).sort();
    const ordered = [];

    while (ready.length > 0) {
      const node = ready.shift();
      if (!excludeKeys.has(node)) {
        ordered.push(splitEntityKey(node));
      }
      const neighbors = this.#forward.get(node);
      if (!neighbors) continue;
      let addedToReady = false;
      for (const next of neighbors) {
        if (!reachable.has(next)) continue;
        const nextDeg = inDegree.get(next) - 1;
        inDegree.set(next, nextDeg);
        if (nextDeg === 0) {
          ready.push(next);
          addedToReady = true;
        }
      }
      if (addedToReady) ready.sort();
    }

    return ordered;
  }

  /**
   * Canonical sorted list of edges `[[fromKey, toKey], ...]` for snapshots and hashing.
   */
  listEdges() {
    const edges = [];
    const fromKeys = [...this.#forward.keys()].sort();
    for (const fromKey of fromKeys) {
      const toKeys = [...this.#forward.get(fromKey)].sort();
      for (const toKey of toKeys) {
        edges.push([fromKey, toKey]);
      }
    }
    return edges;
  }

  loadEdges(edges = []) {
    this.clear();
    for (const [fromKey, toKey] of edges) {
      this.addEdgeByKeys(fromKey, toKey);
    }
  }
}
