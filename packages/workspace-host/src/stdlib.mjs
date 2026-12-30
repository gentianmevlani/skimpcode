import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { verifyExecutionReceipt } from '../../sdk/src/receipt.mjs';
import { trustedPublisher } from './stdlib-root.mjs';
import { ascend, patchedBatch } from './ascension.mjs';
import { createGraphProgram } from './darwin-graph-program.mjs';
import { unifiedDiff } from './module-repairs.mjs';

export function verifiedStdlib(
  receipt = JSON.parse(readFileSync(new URL('./verified-stdlib.json', import.meta.url), 'utf8')),
) {
  if (
    !verifyExecutionReceipt(receipt, { expectedPublicKeyPem: trustedPublisher }).valid ||
    receipt.core.kind !== 'islx.verified-stdlib/v1' ||
    receipt.core.mode !== 'preview-only'
  )
    throw Error('UNTRUSTED_STDLIB');
  function freeze(x) {
    if (x && typeof x === 'object') {
      Object.values(x).forEach(freeze);
      Object.freeze(x);
    }
    return x;
  }
  return freeze(receipt.core);
}
export function diagnostics(files) {
  const p = createGraphProgram(files);
  return [...p.getSyntacticDiagnostics(), ...p.getSemanticDiagnostics()].map((d) => ({
    file: d.file?.fileName,
    code: d.code,
    message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
  }));
}
export async function previewGraph(files, entry, current = () => true) {
  const pack = verifiedStdlib();
  const sources = new Map(files),
    stages = [];
  const initial = diagnostics(sources);
  const missing = (d) => d.code === 2339 && d.message.includes("'status'");
  const asyncMismatch = (d) => d.code === 2322 && d.message.includes('Promise<number>');
  if (!initial.length || initial.some((d) => !missing(d) && !asyncMismatch(d)))
    throw Error('UNSUPPORTED_DRIFT');
  for (const [tag, target] of [
    ['status', missing],
    ['async', asyncMismatch],
  ]) {
    const before = diagnostics(sources);
    if (!before.some(target)) continue;
    const others = before.filter((d) => !target(d));
    const result = await ascend({
      problem: { kind: 'graph', entry, trace: [tag], sources, faultSliceFiles: [...sources.keys()] },
      history: { list: () => pack.operators },
      current,
      cold: 'UNSOLVED_BY_ZERO_MODEL_SEARCH',
      check: async (changes) => {
        const copy = new Map(sources);
        for (const edit of patchedBatch(sources, changes)) copy.set(edit.path, edit.after);
        const good = JSON.stringify(diagnostics(copy)) === JSON.stringify(others);
        return { verdict: good ? 'PASS' : 'FAIL' };
      },
    });
    if (result.route !== 'transfer' || result.calls || result.tokens)
      throw Error('NO_TRANSFER ' + tag + ' ' + result.reason);
    for (const edit of patchedBatch(sources, result.changes)) sources.set(edit.path, edit.after);
    stages.push({
      tag,
      hash: result.operatorHash,
      changes: result.changes.length,
      calls: result.calls,
      tokens: result.tokens,
    });
  }
  if (!current() || diagnostics(sources).length) throw Error('UNVERIFIED_GRAPH');
  const patches = [...sources]
    .filter(([path, after]) => files.get(path) !== after)
    .map(([path, after]) => ({ path, after, before: files.get(path) }));
  return {
    sources,
    stages,
    initial,
    patch: patches.map(unifiedDiff).join(''),
    changed: patches.map((p) => p.path),
  };
}
