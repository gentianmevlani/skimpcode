// A composition whose sealed proof fails only because a stored part's laws are weak used to be re-proven with every
// part inlined: minutes or a timeout on deep code (P5 Meridian T4/T5 carry bugs). A bug is now rejected at once with a
// concrete counterexample run on the compiled code, and correct compositions still prove, including ones whose
// values pass 2^53 (exact in Wasm, inexact in JavaScript numbers).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MCP_INDEX = pathToFileURL(resolve(HERE, '../src/index.mjs')).href;

test('weakly sealed compositions: bugs get a concrete counterexample, correct code still proves', async () => {
  const m = await import(MCP_INDEX);
  const root = mkdtempSync(join(tmpdir(), 'islx-sealed-witness-'));
  try {
    mkdirSync(join(root, 'ws'));
    const ctx = await m.createMcpRuntimeContext({ workspaceRoot: join(root, 'ws'), stateDir: join(root, 'state') });
    const pre = ['input.x >= 0', 'input.x <= 1000000000'];
    const crystallize = async (capId, agentJsCode, postconditions) =>
      (await m.callMcpTool('islx_crystallize_js', { capId, title: capId, agentJsCode, normativeContract: { preconditions: pre, postconditions } }, ctx))
        .structuredContent || {};

    // The part's laws only bound its result, so a caller's sealed proof cannot see that it returns x.
    const part = await crystallize('t.part', 'function t_part(x) { return x; }', ['result.value >= 0', 'result.value <= 1000000000']);
    assert.equal(part.promoted, true, part.reason);

    const bug = await crystallize('t.carry_bug', 'function t_carry_bug(x) { return t_part(x) + 1; }', ['result.value <= input.x']);
    assert.equal(bug.promoted, false);
    assert.equal(bug.code, 'DUAL_SMT_FAILED');
    assert.match(String(bug.reason), /Counterexample: \{"x":\d+\} returns \d+/);

    const ok = await crystallize('t.passthrough', 'function t_passthrough(x) { return t_part(x); }', ['result.value <= input.x']);
    assert.equal(ok.promoted, true, ok.reason);

    // Up to 1e16: JavaScript numbers round odd values here, Wasm i64 does not; the law holds exactly.
    const big = await crystallize('t.big', 'function t_big(x) { return t_part(x) * 10000001; }', ['result.value == input.x * 10000001']);
    assert.equal(big.promoted, true, big.reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
