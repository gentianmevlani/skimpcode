import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMcpRuntimeContext, callMcpTool } from '../src/tools.mjs';
import { handleMcpRequest } from '../src/server.mjs';
import { lessonsFromAttempts } from '../src/lessons.mjs';

const contract = { preconditions: ['input.x >= 0', 'input.x <= 1000'], postconditions: ['result.value >= 0'] };
const TERNARY = 'function fee(x) {\n  let total = 10;\n  total += x > 50 ? 5 : 0;\n  return total;\n}';
const FIXED = 'function fee(x) {\n  let total = 10;\n  if (x > 50) {\n    total += 5;\n  }\n  return total;\n}';

test('a decline recovered in project A becomes a lesson shown in project B', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'islx-lessons-'));
  const lessonsPath = join(dir, 'lessons.json');
  try {
    const a = await createMcpRuntimeContext({ workspaceRoot: join(dir, 'a'), stateDir: join(dir, 'a-state'), lessonsPath });
    const declined = await callMcpTool('islx_crystallize_js', { capId: 'a.fee', agentJsCode: TERNARY, normativeContract: contract }, a);
    assert.equal(declined.structuredContent.code, 'LOWERING_UNSUPPORTED');
    const ok = await callMcpTool('islx_crystallize_js', { capId: 'a.fee', agentJsCode: FIXED, normativeContract: contract }, a);
    assert.equal(ok.structuredContent.promoted, true);

    const ledger = JSON.parse(readFileSync(lessonsPath, 'utf8'));
    assert.equal(ledger.lessons.length, 1);
    const [l] = ledger.lessons;
    assert.equal(l.key, 'LOWERING_UNSUPPORTED:CONDITIONAL_EXPRESSION_POSITION');
    assert.equal(l.kind, 'dead_end');
    assert.deepEqual(l.before, ['total += x > 50 ? 5 : 0;']);
    assert.deepEqual(l.after, ['if (x > 50) {', 'total += 5;', '}']);
    assert.deepEqual(l.evidence, ['a.fee@1.0.0']);

    // Project B: another workspace and store, same ledger.
    const b = await createMcpRuntimeContext({ workspaceRoot: join(dir, 'b'), stateDir: join(dir, 'b-state'), lessonsPath });
    const list = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { ctx: b, toolNames: ['islx_crystallize_js'] });
    assert.match(list.result.tools[0].description, /Verified lessons from earlier projects[\s\S]*CONDITIONAL_EXPRESSION_POSITION[\s\S]*`if \(x > 50\) \{`/);
    const again = await callMcpTool('islx_crystallize_js', { capId: 'b.fee', agentJsCode: TERNARY, normativeContract: contract }, b);
    assert.match(again.content[0].text, /Verified fix for this failure from an earlier project/);
    assert.equal(again.structuredContent.lessons[0].key, l.key);

    // Without a ledger nothing is shown or written.
    const c = await createMcpRuntimeContext({ workspaceRoot: join(dir, 'c'), stateDir: join(dir, 'c-state') });
    const plain = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { ctx: c, toolNames: ['islx_crystallize_js'] });
    assert.doesNotMatch(plain.result.tools[0].description, /Verified lessons/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('only the attempt that got past a failure teaches; repeats and unchanged resubmissions do not', () => {
  const d = (code, agentJsCode) => ({ capId: 'x', promoted: false, code, reason: '', agentJsCode, normativeContract: null });
  const p = { capId: 'x', promoted: true, version: '1.0.0', agentJsCode: 'function f(){return 3;}', normativeContract: null };
  // DUAL_SMT twice in a row: the first change did not fix it, so only the second decline teaches.
  const chain = [d('DUAL_SMT_FAILED', 'function f(){return 1;}'), d('DUAL_SMT_FAILED', 'function f(){return 2;}'), p];
  assert.deepEqual(lessonsFromAttempts(chain).map((l) => [l.before, l.after]), [[['function f(){return 2;}'], ['function f(){return 3;}']]]);
  // A timeout resubmitted unchanged and then promoted teaches nothing.
  assert.equal(lessonsFromAttempts([d('PROOF_INCONCLUSIVE', p.agentJsCode), p]).length, 0);
  // No promotion, no lessons.
  assert.equal(lessonsFromAttempts([d('LOWERING_UNSUPPORTED', 'a')]).length, 0);
});
