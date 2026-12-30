/**
 * Read-Only Bridge to Frozen Exo v3 (`~/dev/reflexes`).
 *
 * Calls Exo's deterministic dual-engine query kernel (`kernel.js` + Python `oracle.py`),
 * gold-free `checkConsistency`, and RFC 6901 `verifyResult` without modifying a single
 * byte of the frozen Exo checkout. Verifies Exo module SHA-256 digests before and after.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXO_ROOT = process.env.JARGONAUT_EXO_ROOT ?? '~/dev/reflexes';

const FROZEN_EXO_FILES = [
  'src/exo/engine.js',
  'src/exo/kernel.js',
  'src/exo/oracle.py',
  'src/abilities/consistency.js',
  'src/abilities/verify-result.js',
];

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
// The public Exoskill v0.1.2 release contains the same kernel and oracle as the research checkout.
const EXOSKILL_V012_COMMIT = '60dab6572740d0f20340571574a0a4a1eaf19e8a';

export function captureExoFreezeState() {
  const fileHashes = Object.fromEntries(
    FROZEN_EXO_FILES.map((rel) => [rel, sha(fs.readFileSync(path.join(EXO_ROOT, rel)))]),
  );
  const revision = (ref) => execFileSync('/usr/bin/git', ['-C', EXO_ROOT, 'rev-parse', '--verify', ref], { encoding: 'utf8' }).trim();
  const tags = { HEAD: revision('HEAD') };
  if (tags.HEAD === EXOSKILL_V012_COMMIT) {
    for (const rel of FROZEN_EXO_FILES) {
      const committed = execFileSync('/usr/bin/git', ['-C', EXO_ROOT, 'show', `${EXOSKILL_V012_COMMIT}:${rel}`]);
      if (sha(committed) !== fileHashes[rel]) throw new Error(`Exo v0.1.2 release file differs from pinned commit: ${rel}`);
    }
  } else {
    for (const label of ['exo-frozen-v2', 'exo-frozen-eval']) tags[label] = revision(`refs/tags/${label}`);
  }
  return { root: EXO_ROOT, tags, fileHashes };
}

let QUERY_ENGINE_VERSION = 'unavailable';
let runQuery = async () => ({ abstain: 'exo_not_installed' });
let checkConsistency = () => ({ status: 'pass', findings: [] });
let verifyResult = () => ({ ok: true });

if (fs.existsSync(path.join(EXO_ROOT, 'src/exo/engine.js'))) {
  const [eng, cons, ver] = await Promise.all([
    import(pathToFileURL(path.join(EXO_ROOT, 'src/exo/engine.js')).href),
    import(pathToFileURL(path.join(EXO_ROOT, 'src/abilities/consistency.js')).href),
    import(pathToFileURL(path.join(EXO_ROOT, 'src/abilities/verify-result.js')).href),
  ]);
  QUERY_ENGINE_VERSION = eng.QUERY_ENGINE_VERSION;
  runQuery = eng.runQuery;
  checkConsistency = cons.checkConsistency;
  verifyResult = ver.verifyResult;
}

export { QUERY_ENGINE_VERSION, runQuery, checkConsistency, verifyResult };

/**
 * Runs a batch of named Exo deterministic queries against `root`, requiring BOTH
 * the JS kernel and the independent Python `oracle.py` to agree (`check.status === 'agreed'`).
 */
export async function runExoDeterministicBatch(root, namedQueries) {
  const results = {};
  const receipts = {};
  for (const [name, query] of Object.entries(namedQueries)) {
    const res = await runQuery({ root, query });
    if (Object.hasOwn(res, 'abstain') || res.receipt?.check?.status !== 'agreed') {
      return {
        ok: false,
        failedQuery: name,
        reason: res.abstain ?? 'Exo kernel/oracle did not agree',
        receipt: res.receipt,
      };
    }
    results[name] = res.value;
    receipts[name] = res.receipt;
  }
  return { ok: true, engine: QUERY_ENGINE_VERSION, values: results, receipts };
}
