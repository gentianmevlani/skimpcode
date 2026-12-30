import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parentPort, workerData } from 'node:worker_threads';
import ts from 'typescript';
import { mutations } from './module-mutations.mjs';
import { createSandbox, threw } from './module-sandbox.mjs';

const { sources, guards, replay, searchFiles, extendedSearch } = workerData;
const unsupported = () => { throw Error('UNSUPPORTED_GRAPH'); };
const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, removeComments: true };
const options = fileName => ({ fileName, compilerOptions, reportDiagnostics: true });
const absent = new Set();

function resolve(from, request) {
  if (!/^\.{1,2}\/[\w./-]+$/.test(request)) unsupported();
  const base = posix.join(posix.dirname(from), request);
  const candidates = /\.[jt]s$/.test(base) ? [base, ...(/\.js$/.test(base) ? [base.slice(0, -3) + '.ts'] : [])]
    : ['.ts', '.js', '/index.ts', '/index.js'].map(s => base + s);
  const matches = candidates.filter(p => sources.has(p));
  if (matches.length !== 1) unsupported();
  // Resolve only from the manifest. Ask the host to pin the absence of
  // alternative files that could redirect a relative import on disk.
  if (candidates.length > 1) {
    const stem = base.replace(/\.js$/, '');
    const alternatives = ['.ts', '.tsx', '.js', '.jsx', '.d.ts'].map(ext => stem + ext);
    if (matches[0].startsWith(stem + '/'))
      alternatives.push(...['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.d.ts', 'package.json']
        .map(name => stem + '/' + name));
    for (const p of alternatives) if (p !== matches[0]) absent.add(p);
  }
  return matches[0];
}

function compile(path, text) {
  const result = ts.transpileModule(text, options(path));
  if (result.diagnostics?.some(d => d.category === ts.DiagnosticCategory.Error)) unsupported();
  return result.outputText;
}

function parse(path, text) {
  if (!/\.[jt]s$/.test(path)) unsupported();
  const unit = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (unit.parseDiagnostics.length || unit.referencedFiles.length || unit.typeReferenceDirectives.length) unsupported();
  const imports = Object.create(null);
  function visit(node) {
    if (ts.isTypeNode(node)) return;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const spec = node.moduleSpecifier;
      if (!ts.isStringLiteral(spec)) unsupported();
      const target = resolve(path, spec.text);
      if (target.endsWith('.d.ts') && !unit.isDeclarationFile && !(node.importClause?.isTypeOnly || node.isTypeOnly))
        unsupported();
      imports[spec.text] = target;
    }
    if (ts.isImportEqualsDeclaration(node) || node.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node) && ['require', 'eval', 'Function', 'process'].includes(node.text))) unsupported();
    ts.forEachChild(node, visit);
  }
  visit(unit);
  return { unit, imports, code: unit.isDeclarationFile ? null : compile(path, text) };
}

function suiteFor(guard, modules) {
  const allowed = new Set([guard.file, ...guard.deps]);
  const reachable = new Set();
  function walk(path) {
    if (!allowed.has(path)) unsupported();
    if (reachable.has(path)) return;
    reachable.add(path);
    for (const child of Object.values(modules.get(path).imports)) walk(child);
  }
  walk(guard.file);
  return { ...guard, reachable };
}

async function main() {
  const modules = new Map([...sources].map(([path, text]) => [path, parse(path, text)]));
  const suites = guards.map(g => suiteFor(g, modules));
  const run = await createSandbox();
  const compiled = new Map();
  function evaluate(changes, previous, touched) {
    const overrides = new Map();
    for (const change of changes) {
      const { path, start, end, after } = change;
      const before = sources.get(path);
      if (!compiled.has(change))
        compiled.set(change, compile(path, before.slice(0, start) + after + before.slice(end)));
      overrides.set(path, compiled.get(change));
    }
    const results = [];
    for (const suite of suites) {
      const { file, exportName, reachable, probes } = suite;
      if (touched && !reachable.has(touched)) {
        results.push(...previous.slice(results.length, results.length + probes.length));
        continue;
      }
      const bundle = Object.create(null);
      for (const path of reachable) {
        const { code, imports } = modules.get(path);
        if (code !== null) bundle[path] = [overrides.get(path) ?? code, imports];
      }
      const graph = JSON.stringify(bundle);
      for (const { args, expected } of probes) {
        const actual = run(graph, file, exportName, args);
        results.push({ file, exportName, args, expected, actual: actual === threw ? undefined : actual,
          threw: actual === threw, pass: actual !== threw && isDeepStrictEqual(actual, expected) });
      }
    }
    return results;
  }

  const baseline = evaluate([]);
  const failing = baseline.filter(r => !r.pass);
  const failureIndices = baseline.flatMap((r,i)=>r.pass ? [] : [i]);
  if (replay) return { status: failing.length ? 'RATCHET_REGRESSION' : 'PASS', failureIndices };
  if (!failing.length) return { status: 'ALREADY_PASSING' };
  if (suites.some(g => new Set(g.probes.map(p => JSON.stringify(p.args))).size < 2)) return { status: 'NO_SPEC' };
  const affected = new Set(failing.map(r => r.file));
  const active = new Set(suites.filter(g => affected.has(g.file)).flatMap(g => [...g.reachable]));
  // A restricted search still evaluates the full graph, including read-only test adapters.
  const slots = [...active].filter(path => !modules.get(path).unit.isDeclarationFile && (!searchFiles || searchFiles.includes(path)))
    .flatMap(path => mutations(modules.get(path).unit, failing))
    .sort((a, b) => a.priority - b.priority || Number(affected.has(b.path)) - Number(affected.has(a.path)));
  const visited = new Set();
  // The larger offline profile changes the budget, never the mutations,
  // beam width or acceptance gates. Live workspace checks keep the defaults.
  const maxSlots = extendedSearch ? 512 : 32;
  const maxAttempts = extendedSearch ? 4096 : 96;
  const deadline = performance.now() + (extendedSearch ? 120_000 : 10_000);
  let frontier = [{ changes: [], results: baseline, score: failing.length }];
  let attempts = 0;
  function confirm(changes) {
    // Re-run the complete proposal in fresh heaps, then leave out each
    // changed file. Only an observed wrong value establishes necessity.
    if (evaluate(changes).some(r => !r.pass)) return { status: 'MODULE_UNVERIFIED' };
    for (const change of changes) {
      const without = evaluate(changes.filter(c => c !== change));
      if (without.every(r => r.pass)) return { status: 'NO_VERIFIED_CANDIDATE' };
    }
    const { pass, ...witness } = failing[0];
    return { status: 'CANDIDATE', changes: changes.map(({ priority, ...change }) => change),
      necessaryFiles: changes.length, attempts, depth: changes.length, tests: baseline.length,
      failedBefore: failing.length, witness };
  }

  // Try the best structural edit on each failing entry together. Replaying
  // the removals still has to show that all of them contribute.
  if (affected.size >= 2 && affected.size <= 4) {
    const parallel = [...affected].map(file => slots.find(s => s.path === file && s.priority < 2));
    if (parallel.every(Boolean)) {
      attempts++;
      let passed = false;
      try { passed = evaluate(parallel).every(r => r.pass); } catch { /* Try smaller subsets. */ }
      if (passed) {
        const verified = confirm(parallel);
        if (verified.status !== 'NO_VERIFIED_CANDIDATE') return verified;
      }
    }
  }
  // Keep neutral steps for coupled failures. One helper fix may be
  // invisible until the caller also changes. Never sacrifice a passing case.
  for (let depth = 1; depth <= 4 && frontier.length; depth++) {
    const next = [];
    for (const item of frontier) {
      for (const slot of slots.slice(0, maxSlots)) {
        if (item.changes.some(c => c.path === slot.path)) continue;
        if (next.some(n => n.score < item.score) && slot.priority >= 2) break;
        const changes = [...item.changes, slot];
        const id = changes.map(c => slots.indexOf(c)).sort().join(',');
        if (visited.has(id)) continue;
        visited.add(id);
        if (attempts >= maxAttempts || performance.now() > deadline) return { status: 'SEARCH_LIMIT', attempts };
        attempts++;
        let results;
        try { results = evaluate(changes, item.results, slot.path); }
        catch { continue; }
        if (results.some((r, i) => !r.pass && item.results[i].pass)) continue;
        const score = results.filter(r => !r.pass).length;
        if (!score) return confirm(changes);
        next.push({ changes, results, score });
      }
    }
    frontier = next.sort((a, b) => a.score - b.score).slice(0, 5);
  }
  if (slots.length > maxSlots) return { status: 'SEARCH_LIMIT', attempts };
  const shape = v => v === null ? 'null' : Array.isArray(v) ? 'array' : v?.__darwinTag ?? typeof v;
  const trace = failing.map(r => (r.threw ? 'exception' : shape(r.actual)) + ':' + shape(r.expected));
  const { pass, ...witness } = failing[0];
  return { status:'NO_VERIFIED_CANDIDATE', tests:baseline.length, failedBefore:failing.length, attempts,
    trace, witness, failureIndices };
}

try { parentPort.postMessage({ ...await main(), absent: [...absent] }); }
catch (error) {
  const status = ['UNSUPPORTED_GRAPH', 'GUARD_TARGET_MISSING'].includes(error.message)
    ? error.message : 'MODULE_UNVERIFIED';
  parentPort.postMessage({ status });
}
