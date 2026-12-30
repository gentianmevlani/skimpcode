// A trusted host can supply a bounded teacher and a separate verifier. Neither
// the project nor a model can select a signer, relax the oracle, or publish.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { sha256Hex, signExecutionReceipt, verifyExecutionReceipt } from '../../sdk/src/receipt.mjs';
import {
  analyzeEdge,
  createGraphProgram,
  extractOperator,
  fromHunks,
  instantiate,
  matchesTrigger,
  reservationSignature,
  preparePatch,
} from './relational-ast.mjs';
import {
  applyFileHunks,
  matchAndInstantiateMultiFileOperator,
  minimizeVerified,
} from './darwin-multifile-matcher.mjs';
import { extractMultiFileOperator } from './ascension-anti-unify.mjs';
import { generalizeOperators } from './darwin-generalization.mjs';

const kind = 'islx.ascension.operator/v1';
const miss = 'UNSOLVED_BY_ZERO_MODEL_SEARCH';
const trustedRecords = new WeakMap();
export function operatorHistory(dir, keys) {
  if (!keys?.publicKeyPem) throw Error('MISSING_TRUST_ROOT');
  if (keys.privateKey) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const append = (name, value) => {
    if (!keys.privateKey) return false;
    try {
      writeFileSync(join(dir, name), JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code === 'EEXIST') return false;
      throw e;
    }
  };
  const records = () => {
    const ops = [];
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !/^[0-9a-f]{64}\.json$/.test(entry.name)) continue;
      try {
        const r = JSON.parse(readFileSync(join(dir, entry.name), 'utf8'));
        if (
          r.core.kind === kind &&
          verifyExecutionReceipt(r, { expectedPublicKeyPem: keys.publicKeyPem }).valid &&
          entry.name === sha256Hex(r.core.operator) + '.json'
        )
          ops.push(r.core);
      } catch {
        /* Corrupt or unsigned records confer no capability. */
      }
    }
    return ops;
  };
  const history = {
    list() {
      return records().map(r => r.operator);
    },
    // Reserve before inference. A timeout, failed admission, or restart can't
    // silently spend another call for the same problem.
    reserve: digest => append(digest + '.attempt', { digest }),
    admit(operator, proof) {
      if (!keys.privateKey) return false;
      const digest = sha256Hex(operator);
      return (
        append(digest + '.json', signExecutionReceipt({ kind, operator, proof }, keys)) ||
        this.list().some(op => sha256Hex(op) === digest)
      );
    },
  };
  trustedRecords.set(history, records);
  return history;
}

export function patchedBatch(sources, changes) {
  const batch = [];
  for (const path of new Set(changes.map(c => c.path))) {
    const before = sources.get(path);
    const hunks = changes.filter(c => c.path === path).map(c => ({ ...c, replacement: c.after }));
    const { patchedText: after, appliedHunks } = applyFileHunks(before, hunks);
    if (appliedHunks.length !== hunks.length || after === before) throw Error('INVALID_EDIT');
    batch.push({ path, before, after });
  }
  return batch;
}

function graphPatch(edge, patch) {
  if (!Array.isArray(patch.edits) || patch.edits.length > 64) throw Error('INVALID_EDIT');
  const changes = patch.edits.map(({ path, start, end, after }) => {
    const sf = edge.program.getSourceFile(path);
    if (
      !edge.problem.sources.has(path) ||
      typeof after !== 'string' ||
      after.length > 2048 ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > sf.text.length
    )
      throw Error('INVALID_EDIT');
    return { path, start, end, after, before: sf.text.slice(start, end) };
  });
  patchedBatch(edge.problem.sources, changes);
  return changes;
}

// TypeScript often places the diagnostic on the argument in the entry file.
// Include the callee whose contract rejected it. The matcher's existing
// one-hop expansion can then reach the declaration behind an import type.
function diagnosticSlice(program, entry) {
  const slice = new Set([entry]);
  const source = program.getSourceFile(entry);
  if (!source) return slice;
  const checker = program.getTypeChecker();
  const points = program
    .getSemanticDiagnostics(source)
    .map(d => d.start)
    .filter(Number.isInteger);
  function visit(n) {
    if (!points.some(pos => n.pos <= pos && pos < n.end)) return;
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const decl = checker.getResolvedSignature(n)?.declaration?.getSourceFile();
      if (decl && !decl.isDeclarationFile) slice.add(decl.fileName);
    }
    ts.forEachChild(n, visit);
  }
  visit(source);
  return slice;
}

const problemHash = (problem, signature) =>
  sha256Hex({
    files: [...problem.sources].sort(([a], [b]) => a.localeCompare(b)),
    entry: problem.entry,
    exportName: problem.exportName,
    signature,
  });

export async function ascend({ problem, history, teacher, check, current = () => true, cold }) {
  let calls = 0,
    tokens = 0;
  const refuse = reason => ({ route: 'abstain', reason, calls, tokens });
  if (cold !== miss || !current()) return refuse(cold);
  const graph = problem.kind === 'graph';
  const edge = graph
    ? {
        problem,
        program: createGraphProgram(problem.sources),
        signature: { link: { kind: 'symbol-graph' }, trace: [...new Set(problem.trace)].sort() },
      }
    : analyzeEdge(problem);
  if (!edge) return refuse('UNSUPPORTED_GRAPH');
  const slice =
    problem.faultSliceFiles ?? (graph ? diagnosticSlice(edge.program, problem.entry) : [problem.entry]);
  let uncertain = false;
  const verify = async changes => {
    if (uncertain || !current()) return { verdict: 'UNKNOWN' };
    const result = await check(changes);
    if (current() && ['PASS', 'FAIL'].includes(result?.verdict)) return result;
    uncertain = true;
    return { verdict: 'UNKNOWN' };
  };
  async function replay(operator) {
    if (!matchesTrigger(edge, operator.trigger)) return null;
    if (edge.program) {
      const r = await matchAndInstantiateMultiFileOperator({
        program: edge.program,
        operator,
        faultSliceFiles: slice,
        verifyOracle: (_, hunks) => verify(fromHunks(edge, hunks)),
      });
      if (!r.matched) return null;
      return {
        changes: fromHunks(edge, r.hunks),
        ablations: r.ablations,
        evidence: r.evidence,
        metrics: r.metrics,
      };
    }
    const changes = instantiate(edge, operator);
    const verified = changes && (await minimizeVerified(changes, verify, c => c.path));
    if (verified?.hunks.length !== 2) return null;
    return { changes: verified.hunks, ablations: verified.ablations, evidence: verified.evidence };
  }
  const sourceHash = problemHash(problem, edge.signature);
  try {
    for (const op of history.list()) {
      const hit = await replay(op);
      if (hit && current()) return { route: 'transfer', calls, tokens, operatorHash: sha256Hex(op), ...hit };
      if (uncertain) return refuse('ORACLE_UNVERIFIED');
    }
    if (
      !teacher ||
      !current() ||
      !history.reserve(edge.call ? problemHash(problem, reservationSignature(edge)) : sourceHash)
    )
      return refuse(miss);
    calls++;
    const { model, promptTokens, completionTokens, patch } = await teacher({
      problem,
      sites: edge.sites?.map(({ node, ...s }) => s),
      signal: AbortSignal.timeout(120_000),
    });
    if (![promptTokens, completionTokens].every(n => Number.isSafeInteger(n) && n >= 0))
      return refuse('UNMETERED_TEACHING');
    tokens = promptTokens + completionTokens;
    if (tokens > 8192 || completionTokens > 2048) return refuse('TEACHING_LIMIT');
    const proposed = graph ? graphPatch(edge, patch) : preparePatch(edge, patch);
    const verified = await minimizeVerified(proposed, verify, c => c.path);
    if (!verified || new Set(verified.hunks.map(c => c.path)).size < 2) return refuse('TEACHING_PATCH_REJECTED');
    let op;
    if (graph) {
      const sources = new Map(problem.sources);
      for (const edit of patchedBatch(sources, verified.hunks)) sources.set(edit.path, edit.after);
      op = {
        schema: 'islx.relational-edit/v1',
        trigger: edge.signature,
        ...extractMultiFileOperator({ preProgram: edge.program, postProgram: createGraphProgram(sources) }),
      };
    } else op = extractOperator(edge, patch);
    const hit = await replay(op);
    if (!hit || !current()) return refuse('ZERO_MODEL_REPLAY_FAILED');
    const proof = {
      sourceHash,
      ...(problem.repository ? { repository: problem.repository } : {}),
      model,
      promptTokens,
      completionTokens,
      teachingHash: sha256Hex(verified),
      replayHash: sha256Hex(hit),
      files: new Set(hit.changes.map(c => c.path)).size,
      ablations: hit.ablations.length,
    };
    if (!history.admit(op, proof)) return refuse('HISTORY_UNAVAILABLE');
    return { route: 'taught', calls, tokens, operatorHash: sha256Hex(op), ...hit };
  } catch (e) {
    return refuse(e.message === 'REJECT_UNBOUND_SYNTHESIS' ? e.message : 'UNVERIFIED_TEACHING');
  }
}
// Two independent signed examples. Historical oracles stay with the host,
// never inside a learned operator. Replay does not receive a teacher.
export async function admitGeneralization({ left, right, history }) {
  const refuse = reason => ({ admitted: false, reason });
  const examples = [left, right];
  const current = () => examples.every(x => !x.current || x.current());
  try {
    if (!current()) return refuse('STALE');
    const records = examples.map(x =>
      trustedRecords
        .get(x.history)?.()
        .find(r => sha256Hex(r.operator) === x.operatorHash),
    );
    if (
      !records.every(
        (r, i) =>
          r?.proof?.repository &&
          r.proof.repository === examples[i].problem.repository &&
          r.proof.teachingHash &&
          r.proof.replayHash &&
          r.proof.sourceHash === problemHash(examples[i].problem, r.operator.trigger),
      )
    )
      return refuse('UNTRUSTED_HISTORY');
    if (
      records[0].proof.repository === records[1].proof.repository ||
      records[0].proof.sourceHash === records[1].proof.sourceHash
    )
      return refuse('DUPLICATE_SEED');
    const op = generalizeOperators(records[0].operator, records[1].operator);
    if (!op) return refuse('INCOMPATIBLE_EXAMPLES');
    const replays = [];
    for (const { check, problem } of examples) {
      if (!current() || (await check([])).verdict !== 'FAIL') return refuse('UNVERIFIED_BASELINE');
      const r = await ascend({ problem, history: { list: () => [op] }, cold: miss, check, current });
      if (r.route !== 'transfer' || r.calls !== 0 || new Set(r.changes.map(c => c.path)).size < 2)
        return refuse('HISTORICAL_REPLAY_FAILED');
      replays.push(r);
    }
    const proof = {
      kind: 'binary-lgg',
      parents: records.map(({ operator, proof }, i) => ({
        repository: proof.repository,
        sourceHash: proof.sourceHash,
        operatorHash: sha256Hex(operator),
        replayHash: sha256Hex(replays[i]),
        ablations: replays[i].ablations.length,
      })),
    };
    if (!current() || !history.admit(op, proof)) return refuse('HISTORY_UNAVAILABLE');
    return { admitted: true, operatorHash: sha256Hex(op), replays };
  } catch {
    return refuse('UNVERIFIED_GENERALIZATION');
  }
}
