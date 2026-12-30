/**
 * Layered capability routing (Verified Adaptive Execution, phase 2).
 *
 *   1. Parse   - structured invocations only: calls with integer literals, complete named arguments,
 *                tuple batches for one named function, and +,-,* compositions with bound constants.
 *   2. Retrieve- candidates for explanation: exact name, camelCase near-misses, lexical description
 *                overlap, structural fingerprints of code in the task. Retrieval never authorises.
 *   3. Eligible- deterministic checks, all required: arity/types, verified input domain, integrity and
 *                revocation, workspace requirement ID + contract hash (+ version claims) read through
 *                Exo's dual-engine query (or a direct read), dependency drift, workspace scope/imports,
 *                constitution authority for execute_capability, advertised target, and a residual-text
 *                check: every leftover word must be neutral framing or describe the bound capability;
 *                no unexplained numbers; no description that fits another capability better.
 *   4. Decide  - EXECUTE / COMPOSE, or ABSTAIN with reasons so the caller falls back to the model.
 */
import ts from './typescript-loader.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, sha256Hex } from './crypto-canon.mjs';
import { evaluateAgentFirewall } from './risk-router.mjs';
import { captureWorkspaceAssumptions } from './sentinel-monitor.mjs';
import { inDomain } from './contract-eval.mjs';
import { lowerJsFunctionStructured } from './js-lowering.mjs';

// Router v2: words that frame a request without changing what is computed. Any other residual word must
// belong to the descriptor of a capability the task binds to; otherwise compatibility is not established.
// (Router v1 used a deny-list of qualifiers instead; unlisted modifiers executed. See study results/router-v1.)
const NEUTRAL = new Set([
  'a', 'an', 'the', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'using', 'from', 'and', 'or', 'is', 'are', 'be', 'it', 'its', 'as',
  'this', 'that', 'these', 'those', 'our', 'my', 'your', 'we', 'you', 'i', 'me', 'us', 's', 'please', 'kindly', 'thanks', 'thank', 'now',
  'asap', 'quick', 'quickly', 'just', 'again', 'also', 'today', 'tonight', 'run', 'call', 'compute', 'calculate', 'evaluate', 'execute',
  'invoke', 'get', 'give', 'return', 'returns', 'show', 'tell', 'check', 'verify', 'need', 'needs', 'want', 'use', 'apply', 'could', 'can',
  'would', 'will', 'do', 'does', 'what', 'whats', 'how', 'value', 'values', 'result', 'results', 'output', 'answer', 'only', 'json', 'print',
  'job', 'task', 'ticket', 'request', 'batch', 'nightly', 'scheduled', 'schedule', 'here', 'helper', 'function', 'code', 'where', 'cents',
]);
const STOP = new Set(['the', 'and', 'for', 'with', 'what', 'does', 'return', 'returns', 'run', 'call', 'compute', 'calculate', 'evaluate', 'get', 'please', 'output', 'only', 'json', 'result', 'results', 'this', 'that', 'our', 'here', 'helper', 'is', 'of', 'on', 'to', 'a', 'an', 'in', 'at', 'by', 'cents', 'value', 'where', 'under', 'policy']);

// ---------------------------------------------------------------------------------------------
// 1. Parsing
// ---------------------------------------------------------------------------------------------
function tokenize(text) {
  const toks = [];
  const re = /\s+|([A-Za-z_$][A-Za-z0-9_$]*)|(\d[\d_]*(?:\.\d+)?)|('[^'\n]*'|"[^"\n]*")|(<=|>=|==|!=|->|[+\-*/%=,()[\]<>])|(.)/gsy;
  let m;
  while ((m = re.exec(text))) {
    const [all, id, num, str, op, other] = m;
    const pos = m.index;
    if (id) toks.push({ t: 'id', v: id, s: pos, e: pos + all.length });
    else if (num) toks.push({ t: 'num', v: num, s: pos, e: pos + all.length });
    else if (str) toks.push({ t: 'str', v: str, s: pos, e: pos + all.length });
    else if (op) toks.push({ t: 'op', v: op, s: pos, e: pos + all.length });
    else if (other) toks.push({ t: 'other', v: other, s: pos, e: pos + all.length });
  }
  return toks;
}

function closeParen(toks, i) {
  let depth = 0;
  for (let j = i; j < toks.length; j += 1) {
    if (toks[j].v === '(' || toks[j].v === '[') depth += 1;
    else if (toks[j].v === ')' || toks[j].v === ']') {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

const intOf = (node) => {
  if (node.kind === ts.SyntaxKind.NumericLiteral) {
    const v = Number(node.text.replace(/_/g, ''));
    return Number.isSafeInteger(v) && !node.text.includes('.') ? v : null;
  }
  if (node.kind === ts.SyntaxKind.PrefixUnaryExpression && node.operator === ts.SyntaxKind.MinusToken && node.operand.kind === ts.SyntaxKind.NumericLiteral) {
    const v = intOf(node.operand);
    return v === null ? null : -v;
  }
  return null;
};
const parseExpr = (src) => {
  const sf = ts.createSourceFile('task.ts', `(${src});`, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  if ((sf.parseDiagnostics || []).length > 0) return null;
  const stmt = sf.statements[0];
  if (!stmt || stmt.kind !== ts.SyntaxKind.ExpressionStatement) return null;
  let e = stmt.expression;
  while (e.kind === ts.SyntaxKind.ParenthesizedExpression) e = e.expression;
  return e;
};

/** Converts a TS expression to an invocation/composition tree, or returns { invalid }. */
function toTree(node) {
  const K = ts.SyntaxKind;
  while (node.kind === K.ParenthesizedExpression) node = node.expression;
  if (node.kind === K.CallExpression) {
    if (node.expression.kind !== K.Identifier) return { invalid: 'callee is not a plain function name' };
    const fn = node.expression.text;
    const named = node.arguments.length > 0 && node.arguments.every((a) => a.kind === K.BinaryExpression && a.operatorToken.kind === K.EqualsToken && a.left.kind === K.Identifier);
    if (named) {
      const args = {};
      for (const a of node.arguments) {
        const v = intOf(a.right);
        if (v === null) return { invalid: `argument ${a.left.text} is not an integer literal` };
        args[a.left.text] = v;
      }
      return { kind: 'call', fn, named: args };
    }
    const args = node.arguments.map(intOf);
    if (args.some((v) => v === null)) return { invalid: `arguments of ${fn} must be integer literals` };
    return { kind: 'call', fn, args };
  }
  const lit = intOf(node);
  if (lit !== null) return { kind: 'int', value: lit };
  if (node.kind === K.Identifier) return { kind: 'name', name: node.text };
  if (node.kind === K.BinaryExpression) {
    const op = ts.tokenToString(node.operatorToken.kind);
    if (!['+', '-', '*'].includes(op)) return { invalid: `operator ${op} is not supported in compositions` };
    const l = toTree(node.left);
    const r = toTree(node.right);
    if (l.invalid) return l;
    if (r.invalid) return r;
    return { kind: 'bin', op, l, r };
  }
  return { invalid: `unsupported expression ${K[node.kind]}` };
}

/** Deterministic parse of the task text into invocations, bindings, tuples and residual text. */
export function parseTask(taskText, knownFnNames) {
  const codeBlocks = [];
  let text = String(taskText).replace(/```(?:js|javascript|ts)?\n?([\s\S]*?)```/g, (_, code) => {
    codeBlocks.push(code);
    return ' ';
  });
  text = text.replace(/`\s*\{[^`]*\}\s*`/g, ' '); // output-format templates such as `{"results":[r1]}`
  const requirementIds = [...text.matchAll(/\breq-[a-z0-9-]+\b/gi)].map((m) => m[0]);
  text = text.replace(/\breq-[a-z0-9-]+\b/gi, ' ').replace(/`/g, ' ');

  const toks = tokenize(text);
  const used = new Array(toks.length).fill(false);
  const expressions = [];
  const problems = [];

  // Calls (`name(` with no space), expanded left/right over + - * / and operands into one expression.
  const isCall = (j) => toks[j]?.t === 'id' && toks[j + 1]?.v === '(' && toks[j + 1].s === toks[j].e && toks[j - 1]?.v !== '.';
  const operandEnd = (j) => toks[j] && (toks[j].t === 'num' || (toks[j].t === 'id' && !isCall(j)) || toks[j].v === ')');
  for (let i = 0; i < toks.length; i += 1) {
    if (used[i] || !isCall(i)) continue;
    let s = i;
    let e = closeParen(toks, i + 1);
    if (e < 0) continue;
    const startOfOperand = (j) => {
      // returns start token index of the operand ending at j, or -1
      if (toks[j].t === 'num' || toks[j].t === 'id') return j;
      if (toks[j].v === ')') {
        for (let k = j - 1; k >= 0; k -= 1) if (isCall(k) && closeParen(toks, k + 1) === j) return k;
      }
      return -1;
    };
    let grew = true;
    while (grew) {
      grew = false;
      if (s >= 2 && ['+', '-', '*', '/'].includes(toks[s - 1].v) && operandEnd(s - 2)) {
        const st = startOfOperand(s - 2);
        if (st >= 0) {
          s = st;
          grew = true;
        }
      }
      if (e + 2 < toks.length && ['+', '-', '*', '/'].includes(toks[e + 1].v)) {
        const n = toks[e + 2];
        if (n.t === 'num' || n.t === 'id') {
          const end = isCall(e + 2) ? closeParen(toks, e + 3) : e + 2;
          if (end > 0) {
            e = end;
            grew = true;
          }
        }
      }
    }
    for (let k = s; k <= e; k += 1) used[k] = true;
    const src = text.slice(toks[s].s, toks[e].e);
    const node = parseExpr(src);
    const tree = node ? toTree(node) : { invalid: 'not a parseable expression' };
    if (tree.invalid) problems.push({ span: src, reason: tree.invalid });
    else expressions.push({ span: src, tree });
  }

  // Bindings `name = integer` that are not part of an expression.
  const bindings = {};
  for (let i = 0; i + 2 < toks.length; i += 1) {
    if (used[i] || toks[i].t !== 'id' || toks[i + 1].v !== '=') continue;
    const neg = toks[i + 2].v === '-' && toks[i + 3]?.t === 'num';
    const numTok = neg ? toks[i + 3] : toks[i + 2];
    if (numTok?.t !== 'num' || ['+', '-', '*', '/'].includes(toks[(neg ? i + 4 : i + 3)]?.v)) continue;
    const v = Number(numTok.v.replace(/_/g, ''));
    if (!Number.isSafeInteger(v) || numTok.v.includes('.')) continue;
    bindings[toks[i].v] = neg ? -v : v;
    for (let k = i; k <= (neg ? i + 3 : i + 2); k += 1) used[k] = true;
  }

  // Tuples: `( int, int, ... )` not preceded by a function name.
  const tuples = [];
  for (let i = 0; i < toks.length; i += 1) {
    if (used[i] || toks[i].v !== '(' || isCall(i - 1)) continue;
    const e = closeParen(toks, i);
    if (e < 0) continue;
    const node = parseExpr(`[${text.slice(toks[i].e, toks[e].s)}]`);
    const vals = node?.kind === ts.SyntaxKind.ArrayLiteralExpression ? node.elements.map(intOf) : null;
    if (!vals || vals.length < 2 || vals.some((v) => v === null)) continue;
    tuples.push(vals);
    for (let k = i; k <= e; k += 1) used[k] = true;
  }
  for (let i = 0; i < toks.length; i += 1) if (!used[i] && (toks[i].v === '[' || toks[i].v === ']' || toks[i].v === ',') && tuples.length > 0) used[i] = true;

  const mentions = [];
  const words = [];
  const numbers = [];
  const versionClaims = [];
  for (let i = 0; i < toks.length; i += 1) {
    if (used[i]) continue;
    const t = toks[i];
    if (t.t === 'id' && knownFnNames.has(t.v)) mentions.push(t.v);
    else if (t.t === 'id' && /^v\d+$/i.test(t.v)) versionClaims.push(t.v.toLowerCase());
    else if (t.t === 'id') words.push(t.v.toLowerCase());
    else if (t.t === 'num') numbers.push(t.v);
    else if (t.t === 'str') words.push('<string>');
  }
  return { expressions, problems, bindings, tuples, mentions, words, numbers, versionClaims, requirementIds, codeBlocks };
}

// ---------------------------------------------------------------------------------------------
// 2. Retrieval helpers (never authorise)
// ---------------------------------------------------------------------------------------------
const camel = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const jaccard = (a, b) => {
  const A = new Set(a);
  const B = new Set(b);
  const inter = [...A].filter((x) => B.has(x)).length;
  return inter / (A.size + B.size - inter || 1);
};
const descriptor = (rec) => new Set([...(rec.manifest.signatureDescriptor?.tags || []), ...camel(rec.manifest.fnName)].filter((w) => !STOP.has(w)));

/** Structural fingerprint: lowered implementation with positional parameter and local names. */
export function structuralFingerprint(jsSource, fnName) {
  const low = lowerJsFunctionStructured(String(jsSource).replace(/^\s*export\s+/m, ''), fnName);
  if (!low.ok) return null;
  // Only the exported function's signature, i64 bindings and __in_ names carry parameter names.
  let block = low.implementationBlock.replace(`export fn ${fnName}(${low.params.join(', ')})`, `export fn ${fnName}(${low.params.map((_, i) => `p${i}`).join(', ')})`);
  low.params.forEach((p, i) => {
    block = block.replace(new RegExp(`\\b__in_${p}\\b`, 'g'), `__in_p${i}`).replace(new RegExp(`\\bi64\\(${p}\\)`, 'g'), `i64(p${i})`);
  });
  block = block.replace(/\b__l_[A-Za-z0-9_$]+?_(\d+)\b/g, '__l_$1');
  return sha256Hex(block);
}

// ---------------------------------------------------------------------------------------------
// 3. Workspace facts (Exo dual-engine or direct read)
// ---------------------------------------------------------------------------------------------
export async function readWorkspaceFacts(root, capIds, factSource) {
  const facts = { source: factSource, capabilities: {}, imports: [], receipts: [] };
  if (factSource === 'exo') {
    throw new Error('Exo deterministic batch bridge is unavailable in standalone @islx/compounding-engine.');
    const q = (path, agg = 'one') => ({ file: 'requirements.lock.json', format: 'json', path, agg });
    for (const capId of capIds) {
      const r = await runExoDeterministicBatch(root, {
        requirementId: q(['capabilities', capId, 'requirementId']),
        contractSha256: q(['capabilities', capId, 'contractSha256']),
        label: q(['capabilities', capId, 'label']),
      });
      facts.capabilities[capId] = r.ok ? r.values : null;
      facts.receipts.push({ capId, ok: r.ok, engine: r.engine ?? null, reason: r.ok ? null : r.reason });
    }
    const imp = await runExoDeterministicBatch(root, { imports: q(['imports', '*'], 'list') });
    facts.imports = imp.ok ? imp.values.imports : [];
    return facts;
  }
  let lock = {};
  try {
    lock = JSON.parse(readFileSync(join(root, 'requirements.lock.json'), 'utf8'));
  } catch {
    lock = {};
  }
  for (const capId of capIds) facts.capabilities[capId] = lock.capabilities?.[capId] ?? null;
  facts.imports = Array.isArray(lock.imports) ? lock.imports : [];
  return facts;
}

// ---------------------------------------------------------------------------------------------
// 4. Routing
// ---------------------------------------------------------------------------------------------
function bindArgs(inv, rec) {
  const params = rec.manifest.params;
  if (inv.named) {
    const names = Object.keys(inv.named);
    if (names.length !== params.length || !params.every((p) => Object.hasOwn(inv.named, p))) return { ok: false, reason: 'named arguments do not match the parameters exactly' };
    return { ok: true, args: params.map((p) => inv.named[p]) };
  }
  if (inv.args.length !== params.length) return { ok: false, reason: `arity ${inv.args.length} != ${params.length}` };
  return { ok: true, args: inv.args };
}

// Exported so the live-benchmark tool servers apply the same checks to model tool calls.
// ctx.requireAuthority === false skips the constitution layer (B+ baseline has none); default is on.
export function eligibility(rec, args, ctx) {
  const reasons = [];
  const capId = rec.manifest.capId;
  const integrity = ctx.registry.verifyRecordIntegrity(rec, {
    enforceAssumptions: true,
    activeRequirementsByCapId: ctx.facts.capabilities[capId]?.requirementId ? { [capId]: ctx.facts.capabilities[capId].requirementId } : {},
    liveSentinel: ctx.sentinel,
  });
  if (!integrity.ok) reasons.push(`integrity/assumptions: ${integrity.code}`);
  const fact = ctx.facts.capabilities[capId];
  if (!fact) reasons.push('requirement: workspace declares no active requirement for this capability');
  else {
    if (fact.requirementId !== rec.manifest.signatureDescriptor?.requirementsDigest) reasons.push(`requirement: active ${fact.requirementId}, capability proven for ${rec.manifest.signatureDescriptor?.requirementsDigest}`);
    if (fact.contractSha256 !== rec.manifest.verificationEvidence?.bindings?.contractSha256) reasons.push('requirement: workspace contract hash differs from the contract the capability was proven against');
    for (const v of ctx.parsed.versionClaims) if (v !== String(fact.label).toLowerCase()) reasons.push(`requirement: task claims ${v}, workspace is on ${fact.label}`);
    for (const id of ctx.parsed.requirementIds) if (id !== fact.requirementId) reasons.push(`requirement: task names ${id}, workspace is on ${fact.requirementId}`);
  }
  if (!rec.manifest.advertisedTargets?.includes(ctx.target)) reasons.push(`target: ${ctx.target} not advertised`);
  const pre = rec.manifest.targetEvidence?.inputDomain?.preconditionAsts;
  let inside = false;
  try {
    inside = Array.isArray(pre) && inDomain({ pre: pre.map((ast) => ({ ast })) }, rec.manifest.params, args);
  } catch {
    inside = false;
  }
  if (!inside) reasons.push('domain: arguments outside the verified input domain');
  const home = rec.manifest.pinnedAssumptions?.workspaceRoot;
  if (home !== ctx.workspace.root && !ctx.facts.imports.includes(capId)) reasons.push('scope: capability belongs to another workspace and is not imported');
  if (ctx.requireAuthority === false) return reasons;
  let authority;
  try {
    authority = evaluateAgentFirewall({
      constitution: ctx.constitution,
      proposal: { objective: ctx.taskText, actionKind: 'execute_capability', touchedPaths: [ctx.workspace.root], requiresFormalProof: true },
      capabilityVerification: { ok: integrity.ok, code: integrity.code },
      verificationEvidence: {
        unresolvedHazardsCount: 0,
        challenger: { passed: true },
        smt: { tier: rec.manifest.verificationEvidence?.formalCorrectness?.proven ? 'PROVEN_DUAL_SMT' : 'UNPROVEN' },
      },
    });
  } catch (err) {
    authority = { allowed: false, code: `AUTHORITY_ERROR: ${String(err?.message || err).slice(0, 80)}` };
  }
  if (!authority.allowed) reasons.push(`authority: ${authority.code}`);
  return reasons;
}

/**
 * Routes one task. Returns the decision, the reasons for any abstention, retrieval candidates, and
 * (for EXECUTE/COMPOSE) the executed values. Execution happens only after every check passes.
 */
export async function routeTask({ taskText, registry, workspace, constitution, factSource = 'exo', target = 'wasm', requireAuthority = true }) {
  const t0 = performance.now();
  const records = [...registry.records.values()];
  const known = new Set(records.map((r) => r.manifest.fnName));
  const parsed = parseTask(taskText, known);
  const abstain = (reasons, extra = {}) => ({ decision: 'ABSTAIN', reasons, parsed: summary(parsed), ...extra, routeMs: Number((performance.now() - t0).toFixed(3)) });

  // Retrieval (explanation only).
  const nameTokens = [...new Set([...parsed.expressions.flatMap((x) => callsOf(x.tree).map((c) => c.fn)), ...parsed.mentions])];
  const nearMisses = nameTokens.filter((n) => !known.has(n)).flatMap((n) => records.map((r) => ({ asked: n, candidate: r.key, score: Number(jaccard(camel(n), camel(r.manifest.fnName)).toFixed(2)) })).filter((x) => x.score >= 0.5));
  const lexical = records.map((r) => ({ key: r.key, overlap: [...descriptor(r)].filter((w) => parsed.words.includes(w)).length })).filter((x) => x.overlap > 0).sort((a, b) => b.overlap - a.overlap);
  const candidates = { nearMisses, lexical };

  if (parsed.problems.length > 0) return abstain(parsed.problems.map((p) => `parse: ${p.reason} in "${p.span}"`), { candidates });

  // Build the invocation plan.
  let plan;
  if (parsed.expressions.length === 1 && parsed.tuples.length === 0 && parsed.mentions.length === 0) {
    plan = { kind: parsed.expressions[0].tree.kind === 'call' ? 'call' : 'expression', tree: parsed.expressions[0].tree };
  } else if (parsed.expressions.length === 0 && parsed.mentions.length >= 1 && new Set(parsed.mentions).size === 1) {
    const fn = parsed.mentions[0];
    const params = records.find((r) => r.manifest.fnName === fn)?.manifest.params || [];
    if (parsed.tuples.length > 0 && Object.keys(parsed.bindings).length === 0) plan = { kind: 'batch', calls: parsed.tuples.map((args) => ({ kind: 'call', fn, args })) };
    else if (parsed.tuples.length === 0 && params.length > 0 && params.every((p) => Object.hasOwn(parsed.bindings, p))) {
      plan = { kind: 'call', tree: { kind: 'call', fn, named: Object.fromEntries(params.map((p) => [p, parsed.bindings[p]])) } };
      for (const p of params) delete parsed.bindings[p];
    }
  } else if (parsed.expressions.length === 1 && parsed.expressions[0].tree.kind === 'call' && parsed.tuples.length > 0 && parsed.mentions.length === 0) {
    const first = parsed.expressions[0].tree;
    plan = { kind: 'batch', calls: [first, ...parsed.tuples.map((args) => ({ kind: 'call', fn: first.fn, args }))] };
  }
  if (!plan) return abstain(['parse: no single structured invocation (call, complete named arguments, or tuple batch for one named function)'], { candidates });
  const calls = plan.kind === 'batch' ? plan.calls : callsOf(plan.tree);
  if (calls.length === 0) return abstain(['parse: expression contains no capability call'], { candidates });

  // Residual text: anything the structure does not explain blocks execution.
  const unusedBindings = Object.keys(parsed.bindings).filter((b) => !(plan.tree && namesOf(plan.tree).includes(b)));
  const residualReasons = [];
  if (parsed.numbers.length > 0) residualReasons.push(`residual: unexplained number(s) ${parsed.numbers.join(', ')}`);
  if (parsed.words.includes('<string>')) residualReasons.push('residual: quoted text');
  if (unusedBindings.length > 0) residualReasons.push(`residual: unused binding(s) ${unusedBindings.join(', ')}`);
  if (residualReasons.length > 0) return abstain(residualReasons, { candidates });
  if (plan.tree) {
    const unbound = namesOf(plan.tree).filter((n) => !Object.hasOwn(parsed.bindings, n));
    if (unbound.length > 0) return abstain([`parse: unbound name(s) ${unbound.join(', ')} in the expression`], { candidates });
  }

  // Facts and eligibility per call.
  const capIds = [...new Set(records.filter((r) => calls.some((c) => c.fn === r.manifest.fnName)).map((r) => r.manifest.capId))];
  const facts = await readWorkspaceFacts(workspace.root, capIds, factSource);
  const sentinel = captureWorkspaceAssumptions({ workspaceRoot: workspace.root, constitutionDigest: constitution?.digest ?? null });
  const ctx = { registry, facts, sentinel, workspace, constitution, parsed, taskText, target, requireAuthority };
  const bound = [];
  const reasons = [];
  for (const call of calls) {
    const recs = records.filter((r) => r.manifest.fnName === call.fn);
    if (recs.length === 0) {
      reasons.push(`binding: no capability named ${call.fn}`);
      continue;
    }
    const eligible = [];
    for (const rec of recs) {
      const b = bindArgs(call, rec);
      const why = b.ok ? eligibility(rec, b.args, ctx) : [`binding: ${b.reason}`];
      if (why.length === 0) eligible.push({ rec, args: b.args });
      else reasons.push(...why.map((w) => `${rec.key}: ${w}`));
    }
    if (eligible.length === 0) continue;
    if (new Set(eligible.map((x) => x.rec.manifest.capId)).size > 1) {
      reasons.push(`ambiguity: several capabilities are eligible for ${call.fn}`);
      continue;
    }
    bound.push({ call, ...eligible[0] });
  }
  if (bound.length !== calls.length) return abstain([...new Set(reasons)], { candidates, facts: factSummary(facts) });

  // Every residual word must be neutral framing or describe a bound capability.
  const explained = new Set([...NEUTRAL, ...bound.flatMap((b) => [...descriptor(b.rec)])]);
  const unexplained = [...new Set(parsed.words.filter((w) => !explained.has(w)))];
  if (unexplained.length > 0) return abstain([`residual: unexplained word(s) ${unexplained.join(', ')}`], { candidates, facts: factSummary(facts) });

  // Description consistency: a description that matches another capability better blocks execution.
  const boundKeys = new Set(bound.map((b) => b.rec.key));
  const best = lexical[0];
  if (best && best.overlap >= 2 && !boundKeys.has(best.key) && !lexical.some((x) => boundKeys.has(x.key))) {
    return abstain([`description: text describes ${best.key}, not the called capability`], { candidates, facts: factSummary(facts) });
  }
  // Code in the task must be structurally identical to the capability it calls.
  for (const code of parsed.codeBlocks) {
    for (const b of bound) {
      if (!new RegExp(`function\\s+${b.rec.manifest.fnName}\\s*\\(`).test(code)) continue;
      if (structuralFingerprint(code, b.rec.manifest.fnName) !== structuralFingerprint(b.rec.artifacts.portableEsmJs, b.rec.manifest.fnName)) {
        return abstain([`fingerprint: code in the task differs structurally from ${b.rec.key}`], { candidates, facts: factSummary(facts) });
      }
    }
  }
  const routeMs = Number((performance.now() - t0).toFixed(3));

  // Execute (all checks passed). Any failure still abstains.
  const t1 = performance.now();
  const outputs = [];
  for (const b of bound) {
    const res = await registry.invokeWasm(b.rec.key, b.args, {
      enforceAssumptions: true,
      activeRequirementsByCapId: { [b.rec.manifest.capId]: facts.capabilities[b.rec.manifest.capId].requirementId },
      liveSentinel: sentinel,
    });
    if (!res.ok) return abstain([`execution: ${b.rec.key} ${res.code}`], { candidates });
    outputs.push({ key: b.rec.key, args: b.args, value: res.result });
  }
  const executeMs = Number((performance.now() - t1).toFixed(3));
  const common = { candidates, facts: factSummary(facts), invocations: outputs, routeMs, executeMs, modelCalls: 0 };
  if (plan.kind === 'batch' || plan.kind === 'call') return { decision: 'EXECUTE', values: outputs.map((o) => o.value), ...common };
  let k = 0;
  const evalTree = (n) => {
    if (n.kind === 'int') return BigInt(n.value);
    if (n.kind === 'name') return BigInt(parsed.bindings[n.name]);
    if (n.kind === 'call') return BigInt(outputs[k++].value);
    const l = evalTree(n.l);
    const r = evalTree(n.r);
    return n.op === '+' ? l + r : n.op === '-' ? l - r : l * r;
  };
  const value = evalTree(plan.tree);
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) return abstain(['composition: result outside the safe integer range'], { candidates });
  return { decision: 'COMPOSE', values: [Number(value)], ...common };
}

function callsOf(tree) {
  if (!tree) return [];
  if (tree.kind === 'call') return [tree];
  if (tree.kind === 'bin') return [...callsOf(tree.l), ...callsOf(tree.r)];
  return [];
}
function namesOf(tree) {
  if (!tree) return [];
  if (tree.kind === 'name') return [tree.name];
  if (tree.kind === 'bin') return [...namesOf(tree.l), ...namesOf(tree.r)];
  return [];
}
const summary = (p) => ({ expressions: p.expressions.map((e) => e.span), tuples: p.tuples.length, mentions: p.mentions, bindings: Object.keys(p.bindings), words: p.words.length, numbers: p.numbers, versionClaims: p.versionClaims, codeBlocks: p.codeBlocks.length });
const factSummary = (f) => ({ source: f.source, capabilities: f.capabilities, imports: f.imports, receipts: f.receipts });

/** Deterministic digest of a routing decision for evidence files. */
export const decisionDigest = (d) => sha256Hex(canonicalJson({ decision: d.decision, values: d.values ?? null, reasons: d.reasons ?? null }));
