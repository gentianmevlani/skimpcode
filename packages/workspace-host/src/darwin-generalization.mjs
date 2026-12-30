// Binary Plotkin anti-unification over role patterns. A disagreement variable
// has a finite domain, never a wildcard. Equal ordered pairs share a variable.
// Keep the emission, guard and all disagreements of a role on the same branch.
import { isDeepStrictEqual as equal } from 'node:util';
import { canonicalJson, sha256Hex } from '../../sdk/src/receipt.mjs';

export function generalizeOperators(a, b) {
  if (
    !a.typeDelta ||
    a.anchorMode !== b.anchorMode ||
    !a.trigger?.trace?.length ||
    a.generalization ||
    b.generalization ||
    a.schema !== 'islx.relational-edit/v1' ||
    a.schema !== b.schema ||
    a.version !== 1 ||
    b.version !== 1 ||
    !equal(a.typeDelta, b.typeDelta) ||
    !equal(a.trigger, b.trigger) ||
    a.roles.length !== b.roles.length ||
    JSON.stringify(a.typeDelta).includes('dynamic')
  )
    return null;
  const constraints = { ...a.constraints, ...b.constraints };
  for (const k of Object.keys(a.constraints))
    if (b.constraints[k] && !equal(a.constraints[k], b.constraints[k])) return null;
  const memo = new Map(),
    choices = [],
    roles = [];
  for (let i = 0; i < a.roles.length; i++) {
    const { lhsPattern: l, rhsTemplate: lt, rhsGuardPattern: lg, ...meta } = a.roles[i];
    const { lhsPattern: r, rhsTemplate: rt, rhsGuardPattern: rg, ...other } = b.roles[i];
    if (!equal(meta, other)) return null;
    const ids = new Set();
    function lgg(x, y) {
      if (equal(x, y)) return x;
      const { children: xs, ...f } = x,
        { children: ys, ...g } = y;
      if (xs && ys && xs.length === ys.length && equal(f, g))
        return { ...f, children: xs.map((c, j) => lgg(c, ys[j])) };
      const key = canonicalJson([x, y]);
      if (!memo.has(key)) {
        memo.set(key, choices.length);
        choices.push([x, y]);
      }
      const id = memo.get(key);
      ids.add(id);
      return { op: 'CHOICE', id };
    }
    const lhsPattern = lgg(l, r);
    const emit = (rhsTemplate, guard) => ({ rhsTemplate, ...(guard ? { rhsGuardPattern: guard } : {}) });
    const left = emit(lt, lg),
      right = emit(rt, rg);
    if (!ids.size && !equal(left, right)) return null;
    roles.push({ ...meta, lhsPattern, ...(ids.size ? { select: [...ids], emissions: [left, right] } : left) });
  }
  if (!choices.length || choices.length > 32 || roles.filter(r => r.select).length > 3) return null;
  const data = {
    version: 1,
    ...(a.anchorMode ? { anchorMode: a.anchorMode } : {}),
    schema: a.schema,
    trigger: a.trigger,
    typeDelta: a.typeDelta,
    roles,
    constraints,
    builtinAllowlistUsed: [...new Set([...a.builtinAllowlistUsed, ...b.builtinAllowlistUsed])].sort(),
    generalization: { kind: 'binary-lgg', choices, parents: [sha256Hex(a), sha256Hex(b)] },
  };
  return { operatorId: 'op_ascension_lgg_' + sha256Hex(data).slice(0, 12), ...data };
}

// At most eight correlated role combinations, independent of file count.
// Materialize only observed subtrees and their corresponding RHS bindings.
export function* operatorVariants(operator) {
  if (!operator.generalization) {
    yield operator;
    return;
  }
  const { generalization, roles, ...base } = operator;
  const n = roles.filter(r => r.select).length;
  if (generalization.kind !== 'binary-lgg' || !n || n > 3 || generalization.choices.length > 32) return;
  outer: for (let mask = 0; mask < 1 << n; mask++) {
    const selected = new Map();
    let bit = 0;
    const result = [];
    for (const role of roles) {
      if (!role.select) {
        result.push(role);
        continue;
      }
      const { select, emissions, lhsPattern, ...meta } = role;
      const branch = (mask >> bit++) & 1;
      for (const id of select) {
        if (selected.has(id) && selected.get(id) !== branch) continue outer;
        selected.set(id, branch);
      }
      const instantiate = node =>
        node.op === 'CHOICE'
          ? generalization.choices[node.id][selected.get(node.id)]
          : node.children
            ? { ...node, children: node.children.map(instantiate) }
            : node;
      result.push({ ...meta, lhsPattern: instantiate(lhsPattern), ...emissions[branch] });
    }
    yield { ...base, roles: result };
  }
}
