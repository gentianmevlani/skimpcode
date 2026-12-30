// Only the order varies. No caller-supplied implementation enters the compiler.
function wrapper(first, second) {
  return `function verifiedChain(x) { return ${second}(${first}(x)); }`;
}
export const COMPOSITION_SOURCE = wrapper('stepOne', 'stepTwo');

export function validExamples(vectors) {
  return Array.isArray(vectors) && vectors.length > 0 && vectors.every(v =>
    Array.isArray(v?.args) && v.args.length === 1 &&
    Number.isSafeInteger(v.args[0]) && Number.isSafeInteger(v.expected));
}

// Only a definite domain rejection rules out an order without a result.
// An unavailable or inconsistent probe leaves the search incomplete.
async function probe(registry, key, args) {
  const out = await registry.invokeWasm(key, args);
  if (out.ok === false && out.code === 'OUT_OF_VERIFIED_DOMAIN') return null;
  if (out.ok !== true || out.key !== key || typeof out.resultBigInt !== 'bigint' ||
      out.result !== Number(out.resultBigInt)) {
    throw new Error('Could not verify composition probe.');
  }
  return out.resultBigInt;
}

export async function matchingOrders(parts, vectors, registry) {
  const matches = [];
  for (const first of parts) {
    for (const second of parts) {
      if (first === second) continue;
      let consistent = true;
      for (const { args, expected } of vectors) {
        const mid = await probe(registry, first.key, args);
        if (mid === null || !Number.isSafeInteger(Number(mid))) {
          consistent = false;
          break;
        }
        const out = await probe(registry, second.key, [Number(mid)]);
        if (out !== BigInt(expected)) {
          consistent = false;
          break;
        }
      }
      if (consistent) matches.push([first.pin, second.pin]);
      if (matches.length > 1) return matches;
    }
  }
  return matches;
}

// A small graph can expand into exponentially many calls. Count both uses of a
// shared branch, but verify and emit the branch only once per traversal.
const MAX_LEAF_CALLS = 64;

export function resolveCompositionGraph(pins, load) {
  const nodes = new Map();
  const visiting = new Set();
  function visit(pin) {
    if (!pin?.id || visiting.has(pin.id) || visiting.size >= MAX_LEAF_CALLS) return null;
    const prior = nodes.get(pin.id);
    if (prior) return pin.hash === undefined || prior.pin.hash === pin.hash ? prior : null;
    const loaded = load(pin);
    if (loaded?.pin?.id !== pin.id || !loaded.pin.hash ||
        (pin.hash !== undefined && pin.hash !== loaded.pin.hash)) return null;
    const node = { ...loaded, calls: 1 };
    if (node.pins) {
      if (!Array.isArray(node.pins) || node.pins.length !== 2 || node.pins[0]?.id === node.pins[1]?.id ||
          node.pins.some(p => !p?.hash)) return null;
      visiting.add(pin.id);
      const first = visit(node.pins[0]);
      const second = first && visit(node.pins[1]);
      visiting.delete(pin.id);
      if (!second) return null;
      node.calls = first.calls + second.calls;
      if (node.calls > MAX_LEAF_CALLS) return null;
    }
    nodes.set(pin.id, node);
    return node;
  }
  const roots = pins.map(visit);
  if (roots.some(root => !root)) return null;
  return { roots, nodes };
}

export function compileDependencies({ roots, nodes }) {
  // Preserve the two original wrapper names and give every other helper a
  // deterministic local name. Only generated wrappers need their calls rebound.
  const names = new Map([[roots[0].pin.id, 'stepOne'], [roots[1].pin.id, 'stepTwo']]);
  return Array.from(nodes.values(), ({ pin, pins, dep }) => {
    if (!names.has(pin.id)) names.set(pin.id, 'chainPart' + names.size);
    const sourceText = pins
      ? wrapper(names.get(pins[0].id), names.get(pins[1].id))
      : dep.sourceText;
    return { ...dep, jsName: names.get(pin.id), sourceText };
  });
}

export function fitsComposition(roots) {
  return roots[0].calls + roots[1].calls <= MAX_LEAF_CALLS;
}
