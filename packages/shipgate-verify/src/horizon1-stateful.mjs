/**
 * Horizon 1: Beyond Pure Math Into Real Stateful Software.
 *
 *   1.1 `proveStatefulTransitionSystem` — Dual-SMT (`Z3` + `cvc5`) proofs over multi-step database,
 *       webhook, and auth state transitions (`idempotent_replay`, `guard_blocks_mutation`).
 *   1.2 `proveCrossFileAuthorityDiff`   — Cross-file TypeScript AST call-graph + Dual-SMT Authority Diff
 *       Prover catching silent multi-tenant row leaks and widened financial payout permissions across PRs.
 *   1.3 `verifyUiAndBackendGate`        — Unified headless Chromium multi-viewport DOM geometry & hit-test
 *       co-verification paired with Dual-SMT backend math proofs.
 */
import { createRequire } from 'node:module';
import { dirname, posix } from 'node:path';
import { compileStructuredTsCandidate, smtStringLit } from '../../crux-engine/src/structured-ts-compiler.mjs';
import { detectSmtSolvers, runDualSmtSolver } from '../../prover-smt/solvers.mjs';
import { checkRules } from '../../workspace-host/src/rule-prover.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function smtLit(val, sort) {
  if (sort === 'Bool') return val ? 'true' : 'false';
  if (sort === 'String') return smtStringLit(String(val ?? ''));
  const b = BigInt(Math.trunc(Number(val ?? 0)));
  return b < 0n ? `(- ${(-b).toString()})` : b.toString();
}

function replaceIdent(expr, fromSym, toExpr) {
  const esc = fromSym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return expr.replace(new RegExp(`(?<![A-Za-z0-9_$])${esc}(?![A-Za-z0-9_$])`, 'g'), toExpr);
}

function coerceModelVal(raw, sort, fallback) {
  if (sort === 'Bool') return raw === undefined ? Boolean(fallback) : Boolean(raw);
  if (sort === 'Int') return raw === undefined ? Number(fallback ?? 0) : Number(raw);
  return typeof raw === 'string' ? raw : String(fallback ?? 'evt_1');
}

/* ============================================================================
 * 1.1 Idempotency & State-Machine Proofs (Dual-SMT Z3 + cvc5)
 * ========================================================================== */

export async function proveStatefulTransitionSystem({
  source,
  fnName = null,
  initialState = {},
  intBounds = {},
  stateBounds = {},
  invariants = [],
  timeoutMs = 8000,
}) {
  const compiled = compileStructuredTsCandidate(source);
  if (fnName && compiled.fnName !== fnName) {
    throw new Error(`Expected function ${fnName}, compiled ${compiled.fnName}`);
  }
  const [stateSchema, eventSchema] = compiled.paramSchemas;
  if (!stateSchema || !eventSchema || stateSchema.kind !== 'object' || eventSchema.kind !== 'object') {
    throw new Error('Transition function must take (state: { ... }, event: { ... }) and return { ... }.');
  }

  const solverInfo = detectSmtSolvers();
  const obligations = [];

  for (const inv of invariants) {
    const lines = ['(set-logic ALL)', '(set-option :produce-models true)'];

    // Symbolic reachable state S_0 (universally quantified across valid ledger bounds!)
    const s0Map = new Map();
    for (const sf of stateSchema.fields) {
      const sym = `s0__${sf.name}`;
      lines.push(`(declare-const ${sym} ${sf.sort})`);
      if (sf.sort === 'Int') {
        const sb = stateBounds[sf.name] || { min: 0, max: 100_000_000 };
        lines.push(`(assert (and (>= ${sym} ${smtLit(sb.min, 'Int')}) (<= ${sym} ${smtLit(sb.max, 'Int')})))`);
      } else if (sf.enumValues?.length) {
        lines.push(`(assert (or ${sf.enumValues.map((v) => `(= ${sym} ${smtStringLit(v)})`).join(' ')}))`);
      }
      s0Map.set(sf.name, sym);
    }

    const declareEventStep = (idx) => {
      const evMap = new Map();
      for (const ef of eventSchema.fields) {
        const sym = `ev${idx}__${ef.name}`;
        lines.push(`(declare-const ${sym} ${ef.sort})`);
        if (ef.sort === 'Int') {
          const eb = intBounds[ef.name] || { min: 0, max: 1_000_000 };
          lines.push(`(assert (and (>= ${sym} ${smtLit(eb.min, 'Int')}) (<= ${sym} ${smtLit(eb.max, 'Int')})))`);
        } else if (ef.enumValues?.length) {
          lines.push(`(assert (or ${ef.enumValues.map((v) => `(= ${sym} ${smtStringLit(v)})`).join(' ')}))`);
        }
        evMap.set(ef.name, sym);
      }
      return evMap;
    };

    const instantiateStep = (stepIdx, prevStateMap, evMap) => {
      const subst = new Map();
      for (const sf of stateSchema.fields) subst.set(sf.smtVar, prevStateMap.get(sf.name));
      for (const ef of eventSchema.fields) subst.set(ef.smtVar, evMap.get(ef.name));

      const nextState = new Map(prevStateMap);
      const outFields = new Map();
      for (const [retKey, retSpec] of compiled.returnVal.fields.entries()) {
        let term = retSpec.term;
        for (const [origSym, targetSym] of subst.entries()) {
          term = replaceIdent(term, origSym, targetSym);
        }
        const outSym = `step${stepIdx}__${retKey}`;
        lines.push(`(define-fun ${outSym} () ${retSpec.sort} ${term})`);
        outFields.set(retKey, { sort: retSpec.sort, sym: outSym });
        if (stateSchema.fields.some((sf) => sf.name === retKey)) {
          nextState.set(retKey, outSym);
        }
      }
      return { nextState, outFields };
    };

    if (inv.kind === 'idempotent_replay') {
      const ev1 = declareEventStep(1);
      const ev2 = declareEventStep(2);
      // Duplicate webhook / message delivery: same event payload replayed
      for (const ef of eventSchema.fields) {
        if (ef.name === inv.eventKeyField || inv.identicalPayload !== false) {
          lines.push(`(assert (= ${ev1.get(ef.name)} ${ev2.get(ef.name)}))`);
        }
      }
      const s1 = instantiateStep(1, s0Map, ev1);
      const s2 = instantiateStep(2, s1.nextState, ev2);

      const protectedFields = inv.protectedStateFields || stateSchema.fields.map((f) => f.name);
      const diffs = protectedFields.map((pf) => `(not (= ${s2.nextState.get(pf)} ${s1.nextState.get(pf)}))`);
      lines.push(`(assert (or ${diffs.join(' ')}))`);
      lines.push('(check-sat)', '(get-model)');

      const smt2 = lines.join('\n');
      const res = await runDualSmtSolver(smt2, { timeoutMs, solverInfo });

      let counterexampleTrace = null;
      if (res.tier === 'FALSIFIED_SMT' && res.counterexample) {
        const concreteS0 = {};
        for (const sf of stateSchema.fields) {
          concreteS0[sf.name] = coerceModelVal(res.counterexample[`s0__${sf.name}`], sf.sort, initialState[sf.name]);
        }
        const concreteEv1 = {};
        const concreteEv2 = {};
        for (const ef of eventSchema.fields) {
          concreteEv1[ef.name] = coerceModelVal(res.counterexample[`ev1__${ef.name}`], ef.sort, 'evt_dup_1');
          concreteEv2[ef.name] = coerceModelVal(res.counterexample[`ev2__${ef.name}`], ef.sort, concreteEv1[ef.name]);
        }
        if (concreteEv1[inv.eventKeyField] === '') {
          concreteEv1[inv.eventKeyField] = 'evt_replay_01';
          concreteEv2[inv.eventKeyField] = 'evt_replay_01';
        }
        const out1 = compiled.evaluateConcrete({
          [stateSchema.name]: concreteS0,
          [eventSchema.name]: concreteEv1,
        });
        const next1 = { ...concreteS0 };
        for (const sf of stateSchema.fields) {
          if (Object.hasOwn(out1, sf.name)) next1[sf.name] = out1[sf.name];
        }
        const out2 = compiled.evaluateConcrete({
          [stateSchema.name]: next1,
          [eventSchema.name]: concreteEv2,
        });
        const next2 = { ...next1 };
        for (const sf of stateSchema.fields) {
          if (Object.hasOwn(out2, sf.name)) next2[sf.name] = out2[sf.name];
        }
        counterexampleTrace = [
          { step: 1, stateBefore: concreteS0, event: concreteEv1, output: out1, stateAfter: next1 },
          { step: 2, stateBefore: next1, event: concreteEv2, output: out2, stateAfter: next2 },
        ];
      }

      obligations.push({
        id: inv.id,
        kind: inv.kind,
        description: inv.description || inv.id,
        tier: res.tier,
        verdict: res.verdict,
        solverAgreement: res.solverAgreement,
        elapsedMs: res.elapsedMs,
        counterexampleTrace,
      });
    } else if (inv.kind === 'guard_blocks_mutation') {
      const ev1 = declareEventStep(1);
      const gField = eventSchema.fields.find((f) => f.name === inv.guardCondition.field);
      if (!gField) {
        throw new Error(`Guard field "${inv.guardCondition.field}" not found on event parameter.`);
      }
      lines.push(`(assert (= ${ev1.get(gField.name)} ${smtLit(inv.guardCondition.equals, gField.sort)}))`);

      const s1 = instantiateStep(1, s0Map, ev1);
      const violations = (inv.protectedStateFields || []).map(
        (pf) => `(not (= ${s1.nextState.get(pf)} ${s0Map.get(pf)}))`,
      );
      if (inv.forbiddenOutput) {
        const outSpec = s1.outFields.get(inv.forbiddenOutput.field);
        if (outSpec) {
          violations.push(`(= ${outSpec.sym} ${smtLit(inv.forbiddenOutput.equals, outSpec.sort)})`);
        }
      }
      lines.push(`(assert (or ${violations.join(' ')}))`);
      lines.push('(check-sat)', '(get-model)');

      const smt2 = lines.join('\n');
      const res = await runDualSmtSolver(smt2, { timeoutMs, solverInfo });

      let counterexampleTrace = null;
      if (res.tier === 'FALSIFIED_SMT' && res.counterexample) {
        const concreteS0 = {};
        for (const sf of stateSchema.fields) {
          concreteS0[sf.name] = coerceModelVal(res.counterexample[`s0__${sf.name}`], sf.sort, initialState[sf.name]);
        }
        const concreteEv1 = {};
        for (const ef of eventSchema.fields) {
          concreteEv1[ef.name] = coerceModelVal(res.counterexample[`ev1__${ef.name}`], ef.sort, false);
        }
        const out1 = compiled.evaluateConcrete({
          [stateSchema.name]: concreteS0,
          [eventSchema.name]: concreteEv1,
        });
        counterexampleTrace = [{ step: 1, stateBefore: concreteS0, event: concreteEv1, output: out1 }];
      }

      obligations.push({
        id: inv.id,
        kind: inv.kind,
        description: inv.description || inv.id,
        tier: res.tier,
        verdict: res.verdict,
        solverAgreement: res.solverAgreement,
        elapsedMs: res.elapsedMs,
        counterexampleTrace,
      });
    } else {
      throw new Error(`Unsupported stateful invariant kind "${inv.kind}"`);
    }
  }

  const allProven = obligations.length > 0 && obligations.every((o) => o.tier === 'PROVEN_DUAL_SMT');
  const anyFalsified = obligations.some((o) => o.tier === 'FALSIFIED_SMT');

  return {
    ok: allProven,
    fnName: compiled.fnName,
    tier: allProven ? 'PROVEN_DUAL_SMT' : anyFalsified ? 'FALSIFIED_SMT' : 'UNKNOWN_SMT',
    solvers: solverInfo,
    obligations,
  };
}

/* ============================================================================
 * 1.2 Cross-File TypeScript API & Multi-Tenant Authority Diff Prover
 * ========================================================================== */

function resolveRelativeTsImport(fromFile, spec, filesMap) {
  if (!spec.startsWith('.')) return null;
  const base = posix.normalize(posix.join(dirname(fromFile.replace(/\\/g, '/')), spec));
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}/index.ts`,
    `${base}/index.js`,
  ];
  return candidates.find((c) => Object.hasOwn(filesMap, c)) || null;
}

function classifySinkCall(calleeText) {
  if (/\bstripe\s*\.\s*(?:payouts|transfers|refunds)\s*\.\s*create\b/.test(calleeText)) {
    return 'financial_payout';
  }
  if (/\bdb\s*\.\s*(?:insert|update|delete)\b/.test(calleeText)) {
    return 'tenant_data_write';
  }
  if (/\bdb\s*\.\s*(?:select|query)\b/.test(calleeText)) {
    return 'tenant_data_read';
  }
  return null;
}

/**
 * Translate a throwing/early-returning guard `if (<cond>) throw ...` into the SMT-LIB condition
 * that MUST hold to pass past the guard (`(not <cond>)`), mapped onto canonical authority symbols:
 *   - `callerAuthenticated` (Bool)
 *   - `callerTenantId` (Int)
 *   - `targetTenantId` (Int)
 *   - `callerRole` (String)
 */
function guardIfConditionToRequiredSmt(condNode, sf, paramAliasMap = new Map()) {
  const resolveExprCanon = (node) => {
    const raw = node.getText(sf).trim();
    if (paramAliasMap.has(raw)) return paramAliasMap.get(raw);
    if (/\.authenticated$/.test(raw)) return 'callerAuthenticated';
    if (/\.tenantId$/.test(raw)) return 'callerTenantId';
    if (/\.role$/.test(raw)) return 'callerRole';
    if (/^(?:targetTenantId|rowTenantId|requestedTenantId|tenantId)$/.test(raw)) return 'targetTenantId';
    return null;
  };

  // `if (!ctx.authenticated) throw ...` -> requires `callerAuthenticated`
  if (ts.isPrefixUnaryExpression(condNode) && condNode.operator === ts.SyntaxKind.ExclamationToken) {
    const target = resolveExprCanon(condNode.operand);
    if (target === 'callerAuthenticated') return 'callerAuthenticated';
  }

  if (ts.isBinaryExpression(condNode)) {
    const op = condNode.operatorToken.kind;

    // Compound `if (ctx.role !== 'owner' && ctx.role !== 'finance_admin') throw`
    // Passing past `if (A && B) throw` requires `(not (and A B))` == `(or (not A) (not B))`!
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const lReq = guardIfConditionToRequiredSmt(condNode.left, sf, paramAliasMap);
      const rReq = guardIfConditionToRequiredSmt(condNode.right, sf, paramAliasMap);
      if (lReq && rReq) return `(or ${lReq} ${rReq})`;
    }
    if (op === ts.SyntaxKind.BarBarToken) {
      const lReq = guardIfConditionToRequiredSmt(condNode.left, sf, paramAliasMap);
      const rReq = guardIfConditionToRequiredSmt(condNode.right, sf, paramAliasMap);
      if (lReq && rReq) return `(and ${lReq} ${rReq})`;
    }

    const leftCanon = resolveExprCanon(condNode.left);
    const rightCanon = resolveExprCanon(condNode.right);

    // `if (a !== b) throw` -> requires `(= a b)`
    if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) {
      if (leftCanon && rightCanon) {
        return `(= ${leftCanon} ${rightCanon})`;
      }
      if (leftCanon === 'callerRole' && ts.isStringLiteral(condNode.right)) {
        return `(= callerRole ${smtStringLit(condNode.right.text)})`;
      }
      if (rightCanon === 'callerRole' && ts.isStringLiteral(condNode.left)) {
        return `(= callerRole ${smtStringLit(condNode.left.text)})`;
      }
      if (leftCanon === 'callerAuthenticated' && condNode.right.kind === ts.SyntaxKind.TrueKeyword) {
        return 'callerAuthenticated';
      }
    }

    // `if (ctx.authenticated === false) throw` -> requires `callerAuthenticated`
    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken) {
      if (leftCanon === 'callerAuthenticated' && condNode.right.kind === ts.SyntaxKind.FalseKeyword) {
        return 'callerAuthenticated';
      }
      if (leftCanon === 'callerRole' && ts.isStringLiteral(condNode.right)) {
        return `(not (= callerRole ${smtStringLit(condNode.right.text)}))`;
      }
    }
  }

  return null;
}

function statementTerminates(stmt) {
  if (ts.isThrowStatement(stmt) || ts.isReturnStatement(stmt)) return true;
  if (ts.isBlock(stmt)) return stmt.statements.some(statementTerminates);
  return false;
}

function buildRepoAuthorityGraph(filesMap) {
  const normFiles = {};
  for (const [k, v] of Object.entries(filesMap || {})) {
    normFiles[k.replace(/\\/g, '/')] = String(v || '');
  }

  const parsedFiles = new Map();
  for (const [filePath, text] of Object.entries(normFiles)) {
    if (!/\.[cm]?[jt]sx?$/i.test(filePath)) continue;
    const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true);
    const imports = new Map(); // localName -> { targetFile, exportedName }
    const functions = new Map(); // fnName -> { name, exported, params, body, sf }

    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const targetFile = resolveRelativeTsImport(filePath, stmt.moduleSpecifier.text, normFiles);
        if (targetFile && stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
          for (const el of stmt.importClause.namedBindings.elements) {
            const local = el.name.text;
            const imported = el.propertyName ? el.propertyName.text : local;
            imports.set(local, { targetFile, exportedName: imported });
          }
        }
      } else if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
        const exported = Boolean(stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
        functions.set(stmt.name.text, {
          name: stmt.name.text,
          exported,
          params: stmt.parameters.map((p) => p.name.getText(sf)),
          body: stmt.body,
          sf,
        });
      }
    }

    parsedFiles.set(filePath, { sf, imports, functions });
  }

  // Extract guard summary and sink reachability for any function `(filePath, fnName)` with parameter alias propagation
  function analyzeFunction(filePath, fnName, paramAliasMap = new Map(), visited = new Set()) {
    const key = `${filePath}::${fnName}`;
    if (visited.has(key)) return { guards: [], sinks: [] };
    const nextVisited = new Set(visited);
    nextVisited.add(key);

    const fileEntry = parsedFiles.get(filePath);
    const fn = fileEntry?.functions.get(fnName);
    if (!fileEntry || !fn) return { guards: [], sinks: [] };

    const activeGuards = [];
    const sinks = [];

    const mapArgToCanon = (argNode) => {
      const txt = argNode.getText(fn.sf).trim();
      if (paramAliasMap.has(txt)) return paramAliasMap.get(txt);
      if (/\.authenticated$/.test(txt)) return 'callerAuthenticated';
      if (/\.tenantId$/.test(txt)) return 'callerTenantId';
      if (/\.role$/.test(txt)) return 'callerRole';
      if (/^(?:targetTenantId|rowTenantId|requestedTenantId)$/.test(txt)) return 'targetTenantId';
      return null;
    };

    for (const stmt of fn.body.statements) {
      // 1. Dominating `if (<cond>) throw / return` guard
      if (ts.isIfStatement(stmt) && !stmt.elseStatement && statementTerminates(stmt.thenStatement)) {
        const reqSmt = guardIfConditionToRequiredSmt(stmt.expression, fn.sf, paramAliasMap);
        if (reqSmt) activeGuards.push(reqSmt);
        continue;
      }

      // 2. Scan calls inside this statement (helper guards, cross-file service calls, or sensitive sinks)
      const callsInStmt = [];
      const collectCalls = (n) => {
        if (ts.isCallExpression(n)) callsInStmt.push(n);
        ts.forEachChild(n, collectCalls);
      };
      collectCalls(stmt);

      for (const call of callsInStmt) {
        const calleeText = call.expression.getText(fn.sf);
        const sinkKind = classifySinkCall(calleeText);
        if (sinkKind) {
          sinks.push({
            sinkId: `${filePath}::${fnName}::${sinkKind}`,
            sinkPath: `${filePath}#${fnName}`,
            sinkKind,
            guards: [...activeGuards],
          });
          continue;
        }

        if (ts.isIdentifier(call.expression)) {
          const localCallee = call.expression.text;
          let targetFile = filePath;
          let targetFnName = localCallee;
          if (!fileEntry.functions.has(localCallee) && fileEntry.imports.has(localCallee)) {
            const imp = fileEntry.imports.get(localCallee);
            targetFile = imp.targetFile;
            targetFnName = imp.exportedName;
          }
          const targetFileEntry = parsedFiles.get(targetFile);
          const calleeDecl = targetFileEntry?.functions.get(targetFnName);
          if (calleeDecl) {
            const childAlias = new Map();
            calleeDecl.params.forEach((pName, idx) => {
              const arg = call.arguments[idx];
              if (!arg) return;
              const mapped = mapArgToCanon(arg);
              if (mapped) {
                childAlias.set(pName, mapped);
              } else {
                const argTxt = arg.getText(fn.sf).trim();
                // Object parameter forwarding (`ctx` -> `ctx`)
                for (const [field, canon] of [
                  ['authenticated', 'callerAuthenticated'],
                  ['tenantId', 'callerTenantId'],
                  ['role', 'callerRole'],
                ]) {
                  const parentKey = `${argTxt}.${field}`;
                  childAlias.set(`${pName}.${field}`, paramAliasMap.get(parentKey) || canon);
                }
              }
            });

            const sub = analyzeFunction(targetFile, targetFnName, childAlias, nextVisited);
            // Helper guard call (`requireSession(ctx)`, `assertSameTenant(ctx.tenantId, targetTenantId)`)
            if (ts.isExpressionStatement(stmt) && sub.sinks.length === 0 && sub.guards.length > 0) {
              activeGuards.push(...sub.guards);
            }
            for (const s of sub.sinks) {
              sinks.push({
                ...s,
                guards: [...activeGuards, ...s.guards],
              });
            }
          }
        }
      }
    }

    return { guards: activeGuards, sinks };
  }

  // Collect all entrypoint -> sink reachability formulas
  const sinkFormulas = new Map(); // key: `${entrypoint} -> ${sinkId}`

  // Prefer HTTP route / API entrypoints (`GET`, `POST`, etc.); fall back to exported functions that directly own sinks
  const routeEntrypoints = [];
  const allExported = [];
  for (const [filePath, entry] of parsedFiles.entries()) {
    for (const fn of entry.functions.values()) {
      if (!fn.exported) continue;
      allExported.push([filePath, fn.name]);
      if (/^(?:GET|POST|PUT|PATCH|DELETE)$/.test(fn.name) || /(?:^|\/)(?:api|routes?)\//i.test(filePath)) {
        routeEntrypoints.push([filePath, fn.name]);
      }
    }
  }
  const chosenEntrypoints = routeEntrypoints.length > 0 ? routeEntrypoints : allExported;

  for (const [filePath, fnName] of chosenEntrypoints) {
    const res = analyzeFunction(filePath, fnName);
    for (const s of res.sinks) {
      const idKey = `${filePath}#${fnName}->${s.sinkId}`;
      const conj = s.guards.length === 0 ? 'true' : s.guards.length === 1 ? s.guards[0] : `(and ${s.guards.join(' ')})`;
      const prev = sinkFormulas.get(idKey);
      sinkFormulas.set(idKey, {
        id: idKey,
        entrypoint: `${filePath}#${fnName}`,
        sinkPath: s.sinkPath,
        sinkKind: s.sinkKind,
        formula: prev ? `(or ${prev.formula} ${conj})` : conj,
      });
    }
  }

  return sinkFormulas;
}

export async function proveCrossFileAuthorityDiff({
  beforeFiles = {},
  afterFiles = {},
  timeoutMs = 5000,
} = {}) {
  const beforeSinks = buildRepoAuthorityGraph(beforeFiles);
  const afterSinks = buildRepoAuthorityGraph(afterFiles);

  if (afterSinks.size === 0) {
    return {
      ok: true,
      verdict: 'PROVEN_NO_WIDENING',
      tier: 'TRIVIAL_NO_SINKS',
      sinksChecked: 0,
      widenedSinks: [],
    };
  }

  const solverInfo = detectSmtSolvers();
  const widenedSinks = [];
  let allDualProven = true;

  for (const [idKey, afterSpec] of afterSinks.entries()) {
    const beforeSpec = beforeSinks.get(idKey);
    // If a brand-new sensitive sink was introduced in an existing route file set where `beforeFiles` existed,
    // `beforeFormula` is `false` unless it had no prior files at all.
    if (!beforeSpec && Object.keys(beforeFiles).length === 0) {
      continue;
    }
    const beforeFormula = beforeSpec ? beforeSpec.formula : 'false';

    const smt2 = [
      '(set-logic ALL)',
      '(set-option :produce-models true)',
      '(declare-const callerAuthenticated Bool)',
      '(declare-const callerTenantId Int)',
      '(declare-const targetTenantId Int)',
      '(declare-const callerRole String)',
      '(assert (and (>= callerTenantId 1) (<= callerTenantId 1000)))',
      '(assert (and (>= targetTenantId 1) (<= targetTenantId 1000)))',
      '(assert (or (= callerRole "owner") (= callerRole "finance_admin") (= callerRole "admin") (= callerRole "member") (= callerRole "viewer") (= callerRole "anonymous")))',
      `(assert ${afterSpec.formula})`,
      `(assert (not ${beforeFormula}))`,
      '(check-sat)',
      '(get-model)',
    ].join('\n');

    const res = await runDualSmtSolver(smt2, { timeoutMs, solverInfo });
    if (res.tier !== 'PROVEN_DUAL_SMT') {
      allDualProven = false;
    }
    if (res.tier === 'FALSIFIED_SMT') {
      widenedSinks.push({
        id: idKey,
        entrypoint: afterSpec.entrypoint,
        sinkPath: afterSpec.sinkPath,
        sinkKind: afterSpec.sinkKind,
        beforeGuardSmt: beforeFormula,
        afterGuardSmt: afterSpec.formula,
        counterexample: {
          callerAuthenticated: Boolean(res.counterexample?.callerAuthenticated),
          callerRole: String(res.counterexample?.callerRole ?? 'anonymous'),
          callerTenantId: Number(res.counterexample?.callerTenantId ?? 1),
          targetTenantId: Number(res.counterexample?.targetTenantId ?? 2),
        },
      });
    }
  }

  const ok = widenedSinks.length === 0 && allDualProven;
  return {
    ok,
    verdict: widenedSinks.length > 0 ? 'AUTHORITY_WIDENED' : ok ? 'PROVEN_NO_WIDENING' : 'UNKNOWN_AUTHORITY_DIFF',
    tier: widenedSinks.length > 0 ? 'FALSIFIED_SMT' : allDualProven ? 'PROVEN_DUAL_SMT' : 'UNKNOWN_SMT',
    sinksChecked: afterSinks.size,
    widenedSinks,
  };
}

/* ============================================================================
 * 1.3 Headless Multi-Viewport UI + Backend Dual-SMT Co-Verification Gate
 * ========================================================================== */

const DEFAULT_VIEWPORTS = Object.freeze([
  { name: 'mobile', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
]);

export async function verifyUiAndBackendGate({
  codeFiles = [],
  htmlContent = '',
  url = null,
  targetSelector = '[data-shipgate-target="checkout"]',
  viewports = DEFAULT_VIEWPORTS,
}) {
  // 1. Prove backend math / contract rules in Dual-SMT (Z3 + cvc5)
  const ruleResults = await checkRules(codeFiles);
  const backendProven =
    ruleResults.length > 0 &&
    ruleResults.every((r) => r.status === 'proven' && !r.weaker);

  // 2. Verify target interactive element across off-screen Chromium viewports
  const { existsSync } = await import('node:fs');
  const { chromium } = await import('playwright-core');
  const execPath = (() => {
    if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
    const candidates = [
      (() => {
        try {
          return chromium.executablePath();
        } catch {
          return null;
        }
      })(),
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ].filter(Boolean);
    return candidates.find((bin) => existsSync(bin)) || undefined;
  })();
  const launchOpts = {
    headless: true,
    ...(execPath ? { executablePath: execPath } : {}),
  };
  const browser = await chromium.launch(launchOpts);
  const viewportReports = [];

  try {
    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();
      if (url) {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
      } else {
        await page.setContent(htmlContent, { waitUntil: 'domcontentloaded' });
      }

      const check = await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) {
          return {
            found: false,
            visible: false,
            disabled: true,
            clipped: true,
            occluded: true,
            reason: `Target selector "${sel}" not found in DOM`,
          };
        }

        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const visible =
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          Number.parseFloat(style.opacity || '1') > 0.05 &&
          style.pointerEvents !== 'none' &&
          rect.width >= 24 &&
          rect.height >= 24;

        const disabled =
          el.hasAttribute('disabled') ||
          el.getAttribute('aria-disabled') === 'true';

        // Check viewport clipping (horizontal overflow or off-screen placement)
        let clipped =
          rect.left < 0 ||
          rect.top < 0 ||
          rect.right > window.innerWidth + 0.5 ||
          rect.bottom > window.innerHeight + 0.5;

        // Check ancestor overflow container clipping
        let parent = el.parentElement;
        while (parent && !clipped) {
          const ps = window.getComputedStyle(parent);
          const clipsX = ['hidden', 'clip', 'scroll', 'auto'].includes(ps.overflowX);
          const clipsY = ['hidden', 'clip', 'scroll', 'auto'].includes(ps.overflowY);
          if (clipsX || clipsY) {
            const pr = parent.getBoundingClientRect();
            if (clipsX && (rect.left < pr.left - 0.5 || rect.right > pr.right + 0.5)) {
              clipped = true;
            }
            if (clipsY && (rect.top < pr.top - 0.5 || rect.bottom > pr.bottom + 0.5)) {
              clipped = true;
            }
          }
          parent = parent.parentElement;
        }

        // Hit-test center point to confirm button is not covered/dead
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        let occluded = true;
        if (cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight) {
          const topEl = document.elementFromPoint(cx, cy);
          occluded = !topEl || (topEl !== el && !el.contains(topEl));
        }

        return {
          found: true,
          visible,
          disabled,
          clipped,
          occluded,
          bounds: {
            left: Math.round(rect.left * 100) / 100,
            top: Math.round(rect.top * 100) / 100,
            width: Math.round(rect.width * 100) / 100,
            height: Math.round(rect.height * 100) / 100,
          },
          reason: !visible
            ? 'Target element is hidden or undersized'
            : disabled
              ? 'Target element is disabled'
              : clipped
                ? 'Target element is clipped by container or viewport'
                : occluded
                  ? 'Target element center is occluded or unreachable'
                  : '',
        };
      }, targetSelector);

      const vpOk = check.found && check.visible && !check.disabled && !check.clipped && !check.occluded;
      viewportReports.push({
        viewport: vp.name,
        width: vp.width,
        height: vp.height,
        ok: vpOk,
        ...check,
      });

      await context.close();
    }
  } finally {
    await browser.close();
  }

  const uiVerified = viewportReports.length > 0 && viewportReports.every((v) => v.ok);
  return {
    ok: backendProven && uiVerified,
    backendProven,
    uiVerified,
    ruleResults,
    viewports: viewportReports,
  };
}
