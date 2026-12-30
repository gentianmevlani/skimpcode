/**
 * Multi-Gate Execution Eligibility & Deterministic Parameter Validator
 * (`@islx/capability-resolver/eligibility-validator`).
 *
 * Enforces Project Zero Trip Requirement 6:
 *   "Never execute on similarity alone. Validate semantic identity, parameter constraints,
 *    preconditions, authority and institutional rule versions."
 */

import { canonicalUnit, evaluateSignatureCompatibility } from './contrastive-matcher.mjs';
import {
  deparameterizeText,
  detectRuleConstantConflict,
  knownQuantityUnit,
  normalizeQuantityUnit,
} from './deparameterize.mjs';
import { PERMISSION_SCOPE_RANK, portNameWords, portValueWords, tokenizeSemanticText } from './signature.mjs';
import { evaluateCapabilityFreshness } from './versioning.mjs';

const RANGE_PAIR_NAMES = [
  ['s', 'e'],
  ['start', 'end'],
  ['from', 'to'],
  ['lo', 'hi'],
  ['min', 'max'],
  ['nor', 'done'],
];

const PORT_NAME_UNIT_HINTS = Object.freeze({
  gt: 'gt',
  grosstons: 'gt',
  gross_tons: 'gt',
  cents: 'cents',
  principal: 'cents',
  total: 'cents',
  payment: 'cents',
  rate: 'cents',
  amount: 'cents',
  taxablecents: 'cents',
  capcents: 'cents',
  principalcents: 'cents',
  bps: 'bps',
  vatbps: 'bps',
  ratebps: 'bps',
  days: 'days',
  overduedays: 'days',
  hours: 'hours',
  allowed: 'hours',
  months: 'months',
  moves: 'moves',
  lengthm: 'm',
  m3: 'm3',
  mm: 'mm',
  kg: 'kg',
  lb: 'lb',
});

const INCOMPATIBLE_DIMENSION_GROUPS = [
  new Set(['kg', 'g', 'lb', 'tons', 'gt', 'nt']),
  new Set(['mm', 'cm', 'm', 'km', 'ft']),
  new Set(['m3', 'l', 'ml']),
  new Set(['cents', 'cents_usd', 'cents_eur']),
  new Set(['ms', 'seconds', 'minutes', 'hours', 'days', 'months', 'years']),
];

function unitsInSameDimensionButDifferent(uA, uB) {
  if (!uA || !uB) return false;
  const a = normalizeQuantityUnit(canonicalUnit(uA) || uA);
  const b = normalizeQuantityUnit(canonicalUnit(uB) || uB);
  if (a === b) return false;
  // Exact currency unit mismatch (`cents_usd` vs `cents_eur`) or mass (`lb` vs `kg`) or time (`days` vs `hours`)
  return INCOMPATIBLE_DIMENSION_GROUPS.some((grp) => grp.has(a) && grp.has(b));
}

function inferPortUnit(port) {
  if (port.unit) return normalizeQuantityUnit(canonicalUnit(port.unit) || port.unit);
  const cleanName = String(port.name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (Object.hasOwn(PORT_NAME_UNIT_HINTS, cleanName)) {
    return PORT_NAME_UNIT_HINTS[cleanName];
  }
  // A trailing unit word in the name: `loa_m` -> m, `distance_km` -> km, `weight_g` -> g.
  const words = portNameWords(port.name);
  if (words.length > 1) {
    const tail = knownQuantityUnit(words[words.length - 1]);
    if (tail) return tail;
  }
  for (const [suffix, u] of [
    ['eurcents', 'cents_eur'],
    ['usdcents', 'cents_usd'],
    ['cents', 'cents'],
    ['bps', 'bps'],
    ['days', 'days'],
    ['hours', 'hours'],
    ['months', 'months'],
    ['moves', 'moves'],
    ['gt', 'gt'],
    ['kg', 'kg'],
    ['lb', 'lb'],
  ]) {
    if (cleanName.endsWith(suffix)) return u;
  }
  return null;
}

/**
 * Safe deterministic arithmetic & boolean evaluator for ISL/JS precondition clauses
 * such as `input.gt >= 1`, `input.s <= input.e`, `input.b1 + input.b2 + input.b3 <= 10000`,
 * or `((input.n >= 0) and (input.d >= 1))`.
 */
export function evaluatePreconditionClause(rawClause, boundInputs = {}) {
  const clause = String(rawClause || '').trim();
  if (!clause || clause === 'true') return { valid: true };

  // Reject any SMT-LIB prefix S-expression if passed from semantic bundles (`(>= x 0)`) — evaluate those too!
  if (clause.startsWith('(') && clause.endsWith(')') && /^\(\s*(?:>=|<=|>|<|=|and|or|not|\+|-|\*)\b/.test(clause)) {
    return evaluateSmtPrecondition(clause, boundInputs);
  }

  // Tokenize infix ISL/JS arithmetic & boolean comparisons strictly (no `eval` / `Function` on untrusted strings!)
  const normalized = clause
    .replace(/\binput\.([A-Za-z_][A-Za-z0-9_]*)\b/g, '$1')
    .replace(/\band\b/gi, '&&')
    .replace(/\bor\b/gi, '||')
    .replace(/\bnot\b/gi, '!');

  const tokens = [];
  let idx = 0;
  while (idx < normalized.length) {
    const ch = normalized[idx];
    if (/\s/.test(ch)) {
      idx += 1;
      continue;
    }
    const twoOrThree = normalized.slice(idx, idx + 3);
    if (twoOrThree === '===' || twoOrThree === '!==') {
      tokens.push({ type: 'op', value: twoOrThree.slice(0, 2) });
      idx += 3;
      continue;
    }
    const two = normalized.slice(idx, idx + 2);
    if (['>=', '<=', '==', '!=', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two });
      idx += 2;
      continue;
    }
    if ('()+-*/%><!'.includes(ch)) {
      tokens.push({ type: ch === '(' || ch === ')' ? ch : 'op', value: ch });
      idx += 1;
      continue;
    }
    const numMatch = normalized.slice(idx).match(/^\d+(?:\.\d+)?/);
    if (numMatch) {
      tokens.push({ type: 'num', value: Number(numMatch[0]) });
      idx += numMatch[0].length;
      continue;
    }
    const idMatch = normalized.slice(idx).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (idMatch) {
      const name = idMatch[0];
      if (name === 'true' || name === 'false') {
        tokens.push({ type: 'bool', value: name === 'true' });
      } else {
        tokens.push({ type: 'id', value: name });
      }
      idx += name.length;
      continue;
    }
    return { valid: false, unsupported: true, reason: `Unsupported token in precondition "${rawClause}"` };
  }

  let pos = 0;
  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++] || null;

  function parseOr() {
    let left = parseAnd();
    while (peek()?.type === 'op' && peek().value === '||') {
      consume();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  }

  function parseAnd() {
    let left = parseCmp();
    while (peek()?.type === 'op' && peek().value === '&&') {
      consume();
      const right = parseCmp();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  }

  function parseCmp() {
    const left = parseAdd();
    const t = peek();
    if (t?.type === 'op' && ['>=', '<=', '>', '<', '==', '!='].includes(t.value)) {
      consume();
      const right = parseAdd();
      if (t.value === '>=') return left >= right;
      if (t.value === '<=') return left <= right;
      if (t.value === '>') return left > right;
      if (t.value === '<') return left < right;
      if (t.value === '==') return left === right;
      if (t.value === '!=') return left !== right;
    }
    return left;
  }

  function parseAdd() {
    let left = parseMul();
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseMul();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseMul() {
    let left = parseUnary();
    while (peek()?.type === 'op' && ['*', '/', '%'].includes(peek().value)) {
      const op = consume().value;
      const right = parseUnary();
      if ((op === '/' || op === '%') && right === 0) throw new Error('DIV_BY_ZERO');
      left = op === '*' ? left * right : op === '/' ? Math.trunc(left / right) : left % right;
    }
    return left;
  }

  function parseUnary() {
    const t = peek();
    if (t?.type === 'op' && (t.value === '-' || t.value === '+' || t.value === '!')) {
      consume();
      const v = parseUnary();
      if (t.value === '-') return -v;
      if (t.value === '+') return +v;
      return !v;
    }
    if (t?.type === '(') {
      consume();
      const inner = parseOr();
      if (peek()?.type === ')') consume();
      return inner;
    }
    if (t?.type === 'num' || t?.type === 'bool') {
      return consume().value;
    }
    if (t?.type === 'id') {
      const name = consume().value;
      if (!Object.hasOwn(boundInputs, name)) {
        throw new Error(`UNBOUND_VAR:${name}`);
      }
      const raw = boundInputs[name];
      return raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
    }
    throw new Error('PARSE_ERR');
  }

  try {
    const result = parseOr();
    if (pos !== tokens.length) {
      return { valid: false, unsupported: true, reason: `Trailing tokens in precondition "${rawClause}"` };
    }
    return { valid: Boolean(result) };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function evaluateSmtPrecondition(clause, boundInputs) {
  // Lightweight recursive S-expr evaluator for simple SMT preconditions `(>= x 0)`, `(and ...)`
  const tokenizeS = (s) => s.match(/\(|\)|[^\s()]+/g) || [];
  const toks = tokenizeS(clause);
  let i = 0;
  function parseNode() {
    const t = toks[i++];
    if (t === '(') {
      const list = [];
      while (i < toks.length && toks[i] !== ')') list.push(parseNode());
      i += 1;
      return list;
    }
    return t;
  }
  function evalNode(node) {
    if (typeof node === 'string') {
      if (node === 'true') return true;
      if (node === 'false') return false;
      if (/^-?\d+$/.test(node)) return Number(node);
      const clean = node.replace(/^input_/, '');
      if (Object.hasOwn(boundInputs, node)) return boundInputs[node];
      if (Object.hasOwn(boundInputs, clean)) return boundInputs[clean];
      throw new Error(`UNBOUND_SMT:${node}`);
    }
    const [head, ...args] = node;
    if (head === 'and') return args.every((a) => Boolean(evalNode(a)));
    if (head === 'or') return args.some((a) => Boolean(evalNode(a)));
    if (head === 'not') return !evalNode(args[0]);
    if (head === '-' && args.length === 1) return -Number(evalNode(args[0]));
    const [l, r] = [evalNode(args[0]), evalNode(args[1])];
    if (head === '+') return l + r;
    if (head === '-') return l - r;
    if (head === '*') return l * r;
    if (head === '>=') return l >= r;
    if (head === '<=') return l <= r;
    if (head === '>') return l > r;
    if (head === '<') return l < r;
    if (head === '=') return l === r;
    throw new Error(`UNSUPPORTED_SMT:${head}`);
  }
  try {
    return { valid: Boolean(evalNode(parseNode())) };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Deterministically binds extracted & explicit parameters to a capability signature's typed input ports.
 * Refuses to guess whenever two or more unbound ports have identical types/units without named or
 * syntactic disambiguation (`AMBIGUOUS_PARAMETER_BINDING`).
 */
export function bindParametersToSignature(signature, { rawPrompt = '', explicitInputs = null, deparam = null } = {}) {
  const ports = signature.typedInputs || [];
  const portNames = ports.map((p) => p.name);
  const parsed = deparam || deparameterizeText(rawPrompt, { knownPortNames: portNames });

  const bound = {};
  const portByLower = new Map(ports.map((p) => [p.name.toLowerCase(), p]));

  // 1. Apply deparam namedBindings first, then caller explicitInputs (caller wins)
  for (const src of [parsed.namedBindings, explicitInputs]) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    for (const [k, v] of Object.entries(src)) {
      if (v === undefined) continue;
      if (ports.some((p) => p.name === k)) {
        bound[k] = v;
      } else {
        const ci = portByLower.get(k.toLowerCase());
        if (ci) bound[ci.name] = v;
        else bound[k] = v;
      }
    }
  }

  // 2. Direct function-call syntax `fn(a, b, c)` when arity matches and function name aligns
  if (parsed.callInvocation && parsed.callInvocation.args.length === ports.length && ports.length > 0) {
    const fnLower = parsed.callInvocation.fnName.toLowerCase().replace(/[^a-z0-9]/g, '');
    const capTail = signature.capabilityId.split(/[./]/).pop().toLowerCase().replace(/[^a-z0-9]/g, '');
    const capFull = signature.capabilityId.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (fnLower === capTail || fnLower === capFull || signature.title.toLowerCase().replace(/[^a-z0-9]/g, '').includes(fnLower)) {
      ports.forEach((p, idx) => {
        if (!Object.hasOwn(bound, p.name)) {
          bound[p.name] = parsed.callInvocation.args[idx];
        }
      });
    }
  }

  const remainingPorts = () => ports.filter((p) => !Object.hasOwn(bound, p.name));
  const usedQtyIndices = new Set();

  // Mark extractedQuantities whose values were already consumed by namedBindings or callInvocation
  for (let qi = 0; qi < parsed.extractedQuantities.length; qi += 1) {
    const q = parsed.extractedQuantities[qi];
    if (q.fromCallSyntax && Object.keys(bound).length === ports.length) {
      usedQtyIndices.add(qi);
    } else if (q.precedingCue && portByLower.has(q.precedingCue)) {
      const p = portByLower.get(q.precedingCue);
      if (bound[p.name] === q.value) usedQtyIndices.add(qi);
    }
  }

  // 3. Explicit range syntax (`from X to Y`, `between X and Y`) for canonical 2-endpoint pairs (`s..e`, `start..end`)
  if (remainingPorts().length >= 2) {
    const rangeMatch = String(rawPrompt || '').match(
      /\b(?:from|between)\s+(?:[A-Za-z_]+\s+)?(-?\d{1,3}(?:,\d{3})+|-?\d+)\s*(?:[A-Za-z_]+\s+)?(?:to|and)\s+(?:[A-Za-z_]+\s+)?(-?\d{1,3}(?:,\d{3})+|-?\d+)\b/i,
    );
    if (rangeMatch) {
      const vStart = Number(rangeMatch[1].replace(/,/g, ''));
      const vEnd = Number(rangeMatch[2].replace(/,/g, ''));
      for (const [startName, endName] of RANGE_PAIR_NAMES) {
        const pStart = portByLower.get(startName);
        const pEnd = portByLower.get(endName);
        if (pStart && pEnd && !Object.hasOwn(bound, pStart.name) && !Object.hasOwn(bound, pEnd.name)) {
          bound[pStart.name] = vStart;
          bound[pEnd.name] = vEnd;
          for (const targetVal of [vStart, vEnd]) {
            const qi = parsed.extractedQuantities.findIndex((q, idx) => !usedQtyIndices.has(idx) && q.value === targetVal);
            if (qi !== -1) usedQtyIndices.add(qi);
          }
          break;
        }
      }
    }
  }

  // 4. Unit-guided deterministic binding + explicit unit-conflict detection!
  const unusedQuantities = () =>
    parsed.extractedQuantities
      .map((q, qi) => ({ ...q, qi }))
      .filter((q) => !usedQtyIndices.has(q.qi));

  // First check for hard unit conflicts on remaining ports (e.g. `400 lb` supplied for a `kg` port)
  for (const q of unusedQuantities()) {
    if (!q.unit) continue;
    const rem = remainingPorts();
    const exactUnitPorts = rem.filter((p) => inferPortUnit(p) === q.unit);
    if (exactUnitPorts.length === 0) {
      const conflictingPort = rem.find((p) => {
        const pu = inferPortUnit(p);
        return pu && unitsInSameDimensionButDifferent(q.unit, pu);
      });
      if (conflictingPort) {
        return {
          ok: false,
          code: 'INPUT_UNIT_MISMATCH',
          reason: `Quantity "${q.raw} ${q.rawUnit || q.unit}" has unit "${q.unit}", incompatible with port "${conflictingPort.name}" expected unit "${inferPortUnit(conflictingPort)}".`,
          boundInputs: bound,
        };
      }
    }
  }

  // Bind uniquely matching unit quantities (`34,250 GT` -> single `gt` port)
  let progress = true;
  while (progress) {
    progress = false;
    const rem = remainingPorts();
    const unused = unusedQuantities();
    for (const p of rem) {
      const pu = inferPortUnit(p);
      if (!pu) continue;
      const sameUnitPorts = rem.filter((other) => inferPortUnit(other) === pu);
      const matchingQtys = unused.filter((q) => q.unit === pu);
      if (sameUnitPorts.length === 1 && matchingQtys.length === 1) {
        bound[p.name] = matchingQtys[0].value;
        usedQtyIndices.add(matchingQtys[0].qi);
        progress = true;
      } else if (sameUnitPorts.length > 1 && matchingQtys.length >= 1) {
        return {
          ok: false,
          code: 'AMBIGUOUS_PARAMETER_BINDING',
          reason: `Multiple ports (${sameUnitPorts.map((x) => x.name).join(', ')}) accept unit "${pu}"; pass explicit named inputs.`,
          boundInputs: bound,
        };
      }
    }
  }

  // 4b. Value words: a mode word or phrase binds its port (`daylight` -> night = 0). Two different values named -> refuse.
  const rawLower = String(rawPrompt || '').toLowerCase();
  const promptWords = new Set(rawLower.match(/[a-z]+/g) || []);
  for (const p of remainingPorts()) {
    const hits = new Set(
      Object.entries(portValueWords(p))
        .filter(([w]) => {
          if (w.includes(' ')) {
            const phraseRe = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\b`);
            return phraseRe.test(rawLower);
          }
          return promptWords.has(w);
        })
        .map(([, v]) => v),
    );
    if (hits.size === 1) bound[p.name] = [...hits][0];
    else if (hits.size > 1) {
      return {
        ok: false,
        code: 'AMBIGUOUS_PARAMETER_BINDING',
        reason: `The request names more than one value for "${p.name}".`,
        boundInputs: bound,
      };
    }
  }

  // 4c. Keyword cues: a number right after a word of exactly one unbound port's name or declared cues
  // (`class 2` -> tier_class, `stage 1` -> stage, `length 160 m`) binds when compatible.
  const PRECEDING_BRIDGE_WORDS = new Set(['of', 'at', 'for', 'on', 'is', 'to', 'a', 'an', 'the']);
  for (const q of unusedQuantities()) {
    const candidateCues = [];
    if (q.precedingCue) candidateCues.push(q.precedingCue);
    if (
      q.precedingCue &&
      PRECEDING_BRIDGE_WORDS.has(q.precedingCue) &&
      Array.isArray(q.precedingWords) &&
      q.precedingWords.length >= 2
    ) {
      candidateCues.push(q.precedingWords[q.precedingWords.length - 2]);
    }
    if (candidateCues.length === 0) continue;
    let boundThis = false;
    for (const cue of candidateCues) {
      const owners = remainingPorts().filter(
        (p) => portNameWords(p.name).includes(cue) || (p.cues || []).includes(cue),
      );
      if (owners.length === 1) {
        const pu = inferPortUnit(owners[0]);
        if (q.unit && pu && pu !== q.unit) continue;
        bound[owners[0].name] = q.value;
        usedQtyIndices.add(q.qi);
        boundThis = true;
        break;
      }
    }
    if (boundThis) continue;
  }

  // 4d. Declared unit/following cues: a number with a unit or immediate suffix cue binds to the one unbound port
  // that declares that cue (`199 m` -> length with cues ["m"], `9,900 p` -> balance with cues ["p"]).
  // A port without the unit among its cues never takes a foreign unit (`145 ft` stays unbound).
  for (const q of unusedQuantities()) {
    const unitCandidates = [...new Set([q.rawUnit, q.unit, !q.unit ? q.followingCue : null].filter(Boolean))];
    if (unitCandidates.length === 0) continue;
    const owners = remainingPorts().filter((p) => {
      const pu = inferPortUnit(p);
      if (pu && q.unit && pu !== q.unit) return false;
      const cues = (p.cues || []).map((c) => String(c).toLowerCase());
      return unitCandidates.some((u) => cues.includes(u));
    });
    if (owners.length === 1) {
      bound[owners[0].name] = q.value;
      usedQtyIndices.add(q.qi);
    }
  }

  // 5. Single-port numeric capability with exactly one unused numeric operand
  const remAfterUnits = remainingPorts();
  const unusedAfterUnits = unusedQuantities();
  if (ports.length === 1 && remAfterUnits.length === 1 && unusedAfterUnits.length === 1) {
    const onlyPort = remAfterUnits[0];
    const onlyQty = unusedAfterUnits[0];
    const pu = inferPortUnit(onlyPort);
    if (pu && onlyQty.unit && unitsInSameDimensionButDifferent(onlyQty.unit, pu)) {
      return {
        ok: false,
        code: 'INPUT_UNIT_MISMATCH',
        reason: `Quantity unit "${onlyQty.unit}" conflicts with port "${onlyPort.name}" unit "${pu}".`,
        boundInputs: bound,
      };
    }
    bound[onlyPort.name] = onlyQty.value;
    usedQtyIndices.add(onlyQty.qi);
  } else if (remAfterUnits.length > 0 && unusedAfterUnits.length > 0) {
    // Multiple unbound ports or multiple untagged numbers remain -> fail closed instead of guessing order!
    return {
      ok: false,
      code: 'AMBIGUOUS_PARAMETER_BINDING',
      reason: `Cannot unambiguously bind [${unusedAfterUnits.map((q) => q.raw).join(', ')}] across unbound ports [${remAfterUnits.map((p) => p.name).join(', ')}].`,
      boundInputs: bound,
    };
  }

  // 5b. Operand bijection: when the request's own numbers fed the binding, every one of them must have bound.
  // A leftover number (`in 2025`, `2 tugs`, a second draft) is a demand the capability does not model.
  const fromCaller = new Set(Object.keys(explicitInputs && typeof explicitInputs === 'object' ? explicitInputs : {}));
  if (ports.some((p) => Object.hasOwn(bound, p.name) && !fromCaller.has(p.name))) {
    const callerValues = [...fromCaller].map((k) => explicitInputs[k]);
    const leftover = unusedQuantities().filter((q) => {
      const i = callerValues.indexOf(q.value);
      if (i === -1) return true;
      callerValues.splice(i, 1);
      return false;
    });
    if (leftover.length > 0) {
      return {
        ok: false,
        code: 'UNBOUND_REQUEST_NUMBER',
        reason: `The request has number(s) no input of "${signature.capabilityId}" takes: ${leftover.map((q) => q.raw).join(', ')}.`,
        boundInputs: bound,
      };
    }
  }

  // 6. Check completeness: for pure/deterministic numeric capabilities with typedInputs, every required
  // (or pure scalar) input port must be bound!
  const enforceAllScalarPorts =
    signature.permissionScope === 'pure' ||
    signature.assuranceTier === 'PROVEN_DUAL_SMT_WASM' ||
    (signature.preconditions && signature.preconditions.length > 0);
  const missing = ports
    .filter((p) => (p.required || (enforceAllScalarPorts && (p.sort === 'Int' || p.sort === 'i64'))) && !Object.hasOwn(bound, p.name))
    .map((p) => p.name);

  if (missing.length > 0) {
    return {
      ok: false,
      code: 'MISSING_REQUIRED_TYPED_INPUT',
      reason: `Missing required typed input(s) for "${signature.capabilityId}": ${missing.join(', ')}.`,
      missingInputs: missing,
      boundInputs: bound,
    };
  }

  return {
    ok: true,
    code: 'PARAMETERS_BOUND',
    boundInputs: bound,
    deparam: parsed,
  };
}

/**
 * Checks whether an institutional capability's `ruleBindings` are still current against the
 * workspace's active institutional rule versions (`activeRuleVersions`).
 */
export function checkInstitutionalRuleFreshness(signature, activeRuleVersions = null) {
  const bindings = signature?.ruleBindings;
  if (!bindings || typeof bindings !== 'object' || Object.keys(bindings).length === 0) {
    return { fresh: true, staleRules: [] };
  }
  // A capability pinned to institutional rules cannot be called fresh without the live versions: fail closed.
  if (!activeRuleVersions || typeof activeRuleVersions !== 'object') {
    return {
      fresh: false,
      unknown: true,
      staleRules: Object.entries(bindings).map(([ruleId, pinned]) => ({ ruleId, pinned: String(pinned), live: 'UNKNOWN' })),
    };
  }

  const staleRules = [];
  for (const [ruleId, pinnedVal] of Object.entries(bindings)) {
    const liveEntry = activeRuleVersions[ruleId];
    if (liveEntry === undefined || liveEntry === null) {
      staleRules.push({ ruleId, pinned: pinnedVal, live: 'MISSING_OR_REPEALED' });
      continue;
    }
    if (typeof liveEntry === 'object') {
      const status = String(liveEntry.status || 'ACTIVE').toUpperCase();
      if (status !== 'ACTIVE' && status !== 'RATIFIED') {
        staleRules.push({ ruleId, pinned: pinnedVal, live: `STATUS_${status}` });
        continue;
      }
      const liveVer = liveEntry.sha256 && String(pinnedVal).startsWith('sha256:')
        ? `sha256:${String(liveEntry.sha256).replace(/^sha256:/, '')}`
        : String(liveEntry.version ?? liveEntry.sha256 ?? '');
      const expected = String(pinnedVal);
      if (liveVer !== expected && liveEntry.version !== expected && liveEntry.sha256 !== expected) {
        staleRules.push({ ruleId, pinned: expected, live: liveVer });
      }
    } else if (String(liveEntry) !== String(pinnedVal)) {
      staleRules.push({ ruleId, pinned: String(pinnedVal), live: String(liveEntry) });
    }
  }

  return {
    fresh: staleRules.length === 0,
    staleRules,
  };
}

/**
 * Validates all 5 mandatory gates before executing any capability:
 *   1. Semantic identity, confidence, contrastive margin & sibling-polarity equivalence
 *   2. Parameter completeness, sort (`Number.isSafeInteger`), unit compatibility & unambiguous binding
 *   3. Formal contract preconditions evaluated on concrete bound inputs
 *   4. Authority scope, non-revoked status (including transitive dependencies), and proof-receipt integrity
 *   5. Institutional rule-version & 6-axis environmental freshness
 */
export function validateExecutionEligibility({
  resolver,
  resolution,
  rawPrompt = '',
  explicitCapabilityId = null,
  explicitInputs = null,
  expectedOutput = null,
  authority = null,
  domain = null,
  activeRuleVersions = null,
  verifyReceiptIntegrity = null,
  requireAutonomousSafeScope = false,
  nowMs = Date.now(),
} = {}) {
  const gates = {
    semanticIdentity: false,
    parameterConstraints: false,
    preconditions: false,
    authorityAndIntegrity: false,
    institutionalRuleVersions: false,
  };

  if (!resolution || !resolution.ok || !resolution.capability) {
    return {
      eligible: false,
      decision: resolution?.decision || 'ABSTAIN',
      code: resolution?.code || 'NO_CAPABILITY_CANDIDATE',
      reason: resolution?.reason || 'Capability resolution did not converge unambiguously.',
      gates,
      boundInputs: null,
    };
  }

  const signature = resolution.capability;
  const parsed = deparameterizeText(rawPrompt, {
    knownPortNames: (signature.typedInputs || []).map((p) => p.name),
  });

  // Gate 1: Semantic identity, rule-constant consistency & sibling-polarity check
  if (!explicitCapabilityId) {
    if (
      resolution.confidence < (resolver?.minConfidence ?? 0.42) ||
      (resolution.nearMisses?.length > 0 && resolution.contrastiveMargin < (resolver?.minContrastiveMargin ?? 0.08))
    ) {
      return {
        eligible: false,
        decision: 'ABSTAIN',
        code: 'LOW_CONFIDENCE_OR_MARGIN',
        reason: `Resolution confidence (${resolution.confidence}) or margin (${resolution.contrastiveMargin}) below safety gate.`,
        gates,
        boundInputs: null,
      };
    }

    const ruleConflict = detectRuleConstantConflict(
      parsed.ruleConstantsByFamily,
      signature._indexed?.ruleConstantsByFamily,
    );
    if (ruleConflict) {
      return {
        eligible: false,
        decision: 'ABSTAIN',
        code: 'RULE_CONSTANT_MISMATCH',
        reason: `Request rule constant conflicts with "${signature.capabilityId}" (${ruleConflict}).`,
        gates,
        boundInputs: null,
      };
    }

    // Sibling-polarity check across active capabilities sharing exact port signature
    if (resolver?.index?.portBuckets && signature._indexed?.portKey) {
      const bucket = resolver.index.portBuckets.get(signature._indexed.portKey) || [];
      if (bucket.length > 1) {
        const lowerRaw = String(rawPrompt || '').toLowerCase();
        const promptStems = new Set(tokenizeSemanticText(parsed.deparameterizedText));
        const ownStems =
          resolver.index.distinctiveSiblingStems?.get(signature.capabilityId) ||
          signature._indexed.distinctiveSiblingStems ||
          [];
        const selfDistinctive = ownStems.some((st) => promptStems.has(st));
        const exactIdMentioned = lowerRaw.includes(signature.capabilityId.toLowerCase());
        if (!exactIdMentioned && !selfDistinctive && resolution.contrastiveMargin < 0.18) {
          const conflictingSiblings = bucket.filter((sibId) => {
            if (sibId === signature.capabilityId) return false;
            const sib = resolver.index.representatives.get(sibId);
            if (!sib) return false;
            if (signature.polarityTag && sib.polarityTag && signature.polarityTag !== sib.polarityTag) return true;
            if (
              signature.polarity &&
              sib.polarity &&
              typeof signature.polarity.sign === 'number' &&
              typeof sib.polarity.sign === 'number' &&
              signature.polarity.sign !== sib.polarity.sign
            ) {
              return true;
            }
            return false;
          });
          if (conflictingSiblings.length > 0) {
            return {
              eligible: false,
              decision: 'CLARIFY',
              code: 'SIBLING_POLARITY_AMBIGUITY',
              reason: `Ambiguous polarity between "${signature.capabilityId}" and [${conflictingSiblings.slice(0, 3).join(', ')}] sharing ports ${signature._indexed.portKey}.`,
              conflictingSiblings,
              gates,
              boundInputs: null,
            };
          }
        }
      }
    }
  }
  gates.semanticIdentity = true;

  // Gate 5 (checked early before execution & also reported cleanly): Institutional rule versions & 6-axis freshness
  const freshness = evaluateCapabilityFreshness(signature, {
    liveBindings: resolver?.liveBindings || null,
    revokedKeys: resolver?.revoked || new Set(),
    nowMs,
  });
  if (!freshness.fresh) {
    return {
      eligible: false,
      decision: freshness.status === 'CAPABILITY_REVOKED' ? 'ABSTAIN' : 'INVALIDATED_RESYNTHESIZE',
      code: freshness.status,
      reason: `Capability "${signature.key}" failed freshness gate (${freshness.status}).`,
      gates,
      boundInputs: null,
    };
  }

  const ruleCheck = checkInstitutionalRuleFreshness(signature, activeRuleVersions);
  if (ruleCheck.unknown) {
    return {
      eligible: false,
      decision: 'ABSTAIN',
      code: 'INSTITUTIONAL_RULE_VERSIONS_UNKNOWN',
      reason: `Capability "${signature.capabilityId}" is pinned to institutional rules (${ruleCheck.staleRules.map((r) => r.ruleId).join(', ')}) but no live rule versions were supplied.`,
      staleRules: ruleCheck.staleRules,
      gates,
      boundInputs: null,
    };
  }
  if (!ruleCheck.fresh) {
    return {
      eligible: false,
      decision: 'INVALIDATED_RESYNTHESIZE',
      code: 'INSTITUTIONAL_RULE_VERSION_STALE',
      reason: `Capability "${signature.capabilityId}" depends on superseded/modified institutional rules: ${ruleCheck.staleRules.map((r) => `${r.ruleId}(${r.pinned}->${r.live})`).join(', ')}.`,
      staleRules: ruleCheck.staleRules,
      gates,
      boundInputs: null,
    };
  }
  gates.institutionalRuleVersions = true;

  // Gate 4: Authority scope, autonomous-pre-model scope cap, transitive dependencies & proof receipt
  if (requireAutonomousSafeScope) {
    const rank = PERMISSION_SCOPE_RANK[signature.permissionScope] ?? 99;
    if (rank > PERMISSION_SCOPE_RANK.read_only) {
      return {
        eligible: false,
        decision: 'ABSTAIN',
        code: 'PRE_MODEL_SCOPE_RESTRICTED',
        reason: `Pre-model zero-LLM routing permits only pure/read_only capabilities; "${signature.capabilityId}" requires "${signature.permissionScope}".`,
        gates,
        boundInputs: null,
      };
    }
  }

  const authCompat = evaluateSignatureCompatibility(signature, {
    authority,
    domain,
    expectedOutput,
    skipInputPorts: true,
  });
  if (!authCompat.compatible) {
    return {
      eligible: false,
      decision: 'ABSTAIN',
      code: authCompat.code,
      reason: authCompat.reason,
      gates,
      boundInputs: null,
    };
  }

  if (typeof verifyReceiptIntegrity === 'function') {
    const receiptOk = verifyReceiptIntegrity(signature);
    if (!receiptOk) {
      return {
        eligible: false,
        decision: 'ABSTAIN',
        code: 'PROOF_RECEIPT_UNVERIFIED',
        reason: `Cryptographic proof receipt verification failed for "${signature.capabilityId}".`,
        gates,
        boundInputs: null,
      };
    }
  }
  gates.authorityAndIntegrity = true;

  // Gate 2: Parameter binding, safe-integer sort, and unit/dimension constraints
  const binding = bindParametersToSignature(signature, {
    rawPrompt,
    explicitInputs,
    deparam: parsed,
  });
  if (!binding.ok) {
    return {
      eligible: false,
      decision: binding.code === 'AMBIGUOUS_PARAMETER_BINDING' || binding.code === 'MISSING_REQUIRED_TYPED_INPUT' ? 'CLARIFY' : 'ABSTAIN',
      code: binding.code,
      reason: binding.reason,
      missingInputs: binding.missingInputs || null,
      gates,
      boundInputs: binding.boundInputs,
    };
  }

  const ioCompat = evaluateSignatureCompatibility(signature, {
    inputs: binding.boundInputs,
    expectedOutput,
    authority,
    domain,
  });
  if (!ioCompat.compatible) {
    return {
      eligible: false,
      decision: 'ABSTAIN',
      code: ioCompat.code,
      reason: ioCompat.reason,
      gates,
      boundInputs: binding.boundInputs,
    };
  }
  gates.parameterConstraints = true;

  // Gate 3: Formal contract preconditions evaluated on concrete bound inputs
  for (const clause of signature.preconditions || []) {
    const preEval = evaluatePreconditionClause(clause, binding.boundInputs);
    if (!preEval.valid) {
      return {
        eligible: false,
        decision: 'ABSTAIN',
        code: 'PRECONDITION_OUT_OF_BOUNDS',
        reason: `Concrete inputs violate contract precondition "${clause}" on "${signature.capabilityId}".`,
        violatedPrecondition: clause,
        gates,
        boundInputs: binding.boundInputs,
      };
    }
  }
  gates.preconditions = true;

  return {
    eligible: true,
    decision: resolution.decision,
    code: 'ALL_ELIGIBILITY_GATES_PASSED',
    reason: null,
    gates,
    boundInputs: binding.boundInputs,
    deparam: parsed,
  };
}
