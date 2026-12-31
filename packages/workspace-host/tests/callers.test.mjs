import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { normalizeSigningKeyPair, sha256Hex, verifyExecutionReceipt } from '../../sdk/src/receipt.mjs';
import { createEditPrecheck, createWorkspaceHost } from '../src/index.mjs';
import { callerResultCurrent } from '../src/caller-result.mjs';
import { signedInspection } from '../src/caller-inspection.mjs';
import { parseCallerQuery } from '../src/caller-query.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skimp-callers-'));
  const root = join(dir, 'project');
  mkdirSync(root);
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, types: [], skipLibCheck: true } }));
  write('price.ts', 'export function double(x: number) { return x * 2; }');
  write('bill.ts', "import { double as twice } from './price';\nexport const gross = () => twice(9);");
  write('unrelated.ts', "export const amount: number = 'bad';");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, root, write };
}

async function conversation(t) {
  const project = fixture(t);
  const provider = t.mock.fn(async () => { throw new Error('Unexpected provider'); });
  const host = await createWorkspaceHost({
    workspaceRoot: project.root, stateDir: join(project.dir, 'state'), signingKeyPair: normalizeSigningKeyPair(),
    loadEcosystem: false, providers: { 'claude-code': provider, default: provider }, providerExecutor: provider,
    runLocalCheck: provider,
  });
  t.after(async () => {
    await host.close();
    assert.equal(provider.mock.callCount(), 0);
  });
  assert.equal((await host.openProject(project.root, { waitForReflexes: false })).ok, true);
  const send = (prompt, extra) => host.submitConversationTurn({ conversationId: host.activeConversationId, prompt, ...extra });
  return { ...project, host, send };
}

test('shared caller queries wait for warmup, validate dependencies and expire on new modules', async t => {
  const { root, write } = fixture(t);
  const service = createEditPrecheck();
  t.after(() => service.closeWorkspace(root));
  const query = options => service.findWorkspaceCallers({ workspaceRoot: root, symbol: 'double', ...options });
  assert.equal((await query({ timeoutMs: 0 })).status, 'PENDING');
  assert.equal((await query({ signal: AbortSignal.abort() })).code, 'CANCELLED');
  const warming = service.warmWorkspace(root);
  const abort = new AbortController();
  const interrupted = query({ signal: abort.signal });
  abort.abort();
  assert.equal((await interrupted).code, 'CANCELLED');
  const first = query();
  const second = query();
  assert.equal((await warming).status, 'READY');
  const result = await first;
  assert.deepEqual(result, await second);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.warm, true);
  assert.equal(result.baselineErrors, 1);
  assert.equal(result.report.total, 1);
  assert.equal(result.report.indexed, false);
  assert.equal((await query({ path: 'price.ts' })).report.indexed, true);
  assert.equal(callerResultCurrent(result, root), true);
  assert.equal(callerResultCurrent(structuredClone(result), root), false);
  assert.ok(!JSON.stringify(result).includes(root));
  write('new.ts', "import { double } from './price'; double(3);");
  assert.equal(callerResultCurrent(result, root), false);
  const changed = await query();
  assert.equal(changed.report.total, 2);
  assert.notEqual(changed.snapshotHash, result.snapshotHash);
  write('unrelated.ts', 'export const amount: number = 123;');
  assert.equal(callerResultCurrent(changed, root), false);
  assert.equal((await query()).baselineErrors, 0);
});

test('invalid paths, missing projects and worker exits leave no caller evidence', async t => {
  const { root, dir } = fixture(t);
  const service = createEditPrecheck();
  t.after(() => service.closeWorkspace(root));
  const base = { workspaceRoot: root, symbol: 'double' };
  symlinkSync(join(root, 'price.ts'), join(root, 'linked.ts'));
  symlinkSync(dir, join(root, 'outside'));
  for (const [input, code] of [
    ...['../secret.ts', '.git/internal.ts', 'node_modules/x.ts', '/abs.ts', 'linked.ts', 'outside/missing.ts'].map(path => [{ path }, 'UNSAFE_PATH']),
    [{ symbol: 'x();' }, 'INVALID_CALLER_QUERY'], [{ workspaceRoot: dir }, 'UNSUPPORTED_PROJECT'],
  ]) {
    const result = await service.findWorkspaceCallers({ ...base, ...input });
    assert.equal(result.code, code);
    assert.equal(result.report, undefined);
  }
  const crashed = createEditPrecheck({ workerURL: new URL('data:text/javascript,process.exit(2)') });
  const failed = await crashed.findWorkspaceCallers(base);
  assert.equal(failed.code, 'LANGUAGE_UNAVAILABLE');
  assert.equal(failed.report, undefined);
});

test('local definitions, references and direct tests respect aliases and private history', async t => {
  const {host, root, write, send} = await conversation(t);
  write('rate.spec.ts', "import { double } from './price';\nexport const cases = { double };");
  write('index.ts', "export { double } from './price';");
  write('misc.ts', 'function ignore(double: number) { return double; }');
  for (const [prompt, mode, files] of [
    ['Where is double defined?', 'definition', []],
    ['Who references double?', 'references', ['bill.ts','rate.spec.ts']],
    ['Which tests reference double from price.ts?', 'affected-tests', ['rate.spec.ts']],
    ['/references price.ts#double', 'references', ['bill.ts','rate.spec.ts']],
    ['/affected-tests double', 'affected-tests', ['rate.spec.ts']],
  ]) {
    const r = await send(prompt);
    assert.equal(r.ok,true,r.reason);
    assert.equal(r.turn.localOnly,true);
    assert.equal(r.metrics.tokensUsed,0);
    assert.equal(r.metrics.modelInvoked,false);
    assert.equal(verifyExecutionReceipt(r.receipt).valid,true);
    const report = r.verification.callers;
    assert.equal(signedInspection(host,host.activeConversationId,r.turn),true);
    const altered = structuredClone(r.turn);
    altered.verification.callers.declaration.path = 'other.ts';
    assert.equal(signedInspection(host,host.activeConversationId,altered),false);
    assert.equal(report.mode,mode);
    assert.equal(report.declaration.path,'price.ts');
    assert.deepEqual(report.calls.map(c=>c.path),files);
    assert.equal(r.receipt.core.callerReportSha256,sha256Hex(report));
    assert.deepEqual(host.enhancementHistory(root, host.activeConversationId, [{prompt,reply:r.text}]),[]);
    assert.match(r.text,/1 existing error/);
  }
  for (const prompt of ['/references ../unsafe.ts#double','/definition','Where is double defined in /bad.ts?']) {
    const r=await send(prompt);
    assert.equal(r.ok,false);
    assert.equal(r.receipt,undefined);
  }
  write('rate.spec.ts','export {};');
  const after = await send('/affected-tests double');
  assert.equal(after.verification.callers.total,0);
  assert.match(after.text,/Indirect coverage/);
});

test('only current static call sites earn signed local inspection receipts', async t => {
  const { host, root, send, write } = await conversation(t);
  const prompt = 'Who calls double?';
  const response = await send(prompt, { testsValidated: true });
  assert.equal(response.ok, true, response.reason);
  assert.equal(response.turn.localOnly, true);
  assert.equal(response.assuranceClass, 'STATIC_ANALYSIS');
  assert.equal(response.metrics.modelInvoked, false);
  assert.equal(response.metrics.tokensUsed, 0);
  assert.equal(verifyExecutionReceipt(response.receipt).valid, true);
  const { core } = response.receipt;
  assert.equal(core.callerReportSha256, sha256Hex(response.verification.callers));
  assert.equal(core.projectSnapshotSha256, response.verification.snapshotHash);
  assert.equal(core.baselineErrors, 1);
  assert.match(response.text, /1 existing error/);
  assert.match(response.text, /gross/);
  assert.ok(!response.text.includes(root));
  assert.deepEqual(host.enhancementHistory(root, host.activeConversationId, [{ prompt, reply: response.text }]), []);
  write('other.ts', 'export const double = () => 0;');
  const ambiguous = await send(prompt);
  assert.equal(ambiguous.code, 'AMBIGUOUS_SYMBOL');
  assert.equal(ambiguous.receipt, undefined);
  assert.equal((await send('/callers other.ts#double')).verification.callers.total, 0);
  const execute = host.sessionManager.executeInteractiveTurn.bind(host.sessionManager);
  t.mock.method(host.sessionManager, 'executeInteractiveTurn', async input => {
    const result = await execute(input);
    write('bill.ts', 'export const gross = () => 0;');
    return result;
  });
  const stale = await send('/callers price.ts#double');
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE');
  assert.equal(stale.receipt, undefined);
  assert.equal(stale.turn.assistantText, '');
});

test('mixed requests, malformed selectors, steering and denied reads cannot dispatch, sign or publish', async t => {
  const { host, send } = await conversation(t);
  for (const extra of [
    { capabilityId: 'workspace.other' }, { expectedCapabilityId: 'workspace.other' },
    { inputs: { x: 1 } }, { proposedCommand: 'pwd' }, { proposedEdits: [{ path: 'bill.ts', content: '' }] },
    { proposedDeletions: ['price.ts'] }, { manualEdit: true }, { executionMode: 'isolated' },
    { customRunner: () => { throw new Error('Untrusted runner'); } }, { subCapabilityId: 'workspace.x' },
    { proposedEgressUrl: 'https://example.invalid' }, { fileRefs: ['bill.ts'] },
  ]) {
    const refused = await send('/callers double', extra);
    assert.equal(refused.ok, false, JSON.stringify(extra));
    assert.equal(refused.turn.localOnly, true);
    assert.equal(refused.turn.providerId, 'local-intelligent');
    assert.equal(refused.turn.modelId, null);
    assert.equal(refused.receipt, undefined);
  }
  assert.equal((await send('Explain /callers ../../bill.ts#double')).code, 'INVALID_CALLER_QUERY');
  assert.equal((await send('/callers double @bill.ts')).code, 'INVALID_CALLER_QUERY');
  const steer = await host.handleBridgeCommand({ type: 'workspace.steerSession', payload: {
    conversationId: host.activeConversationId, mode: 'steer', prompt: 'Who calls double?',
  } });
  assert.equal(steer.code, 'LOCAL_FUNCTION_REQUIRES_TURN');
  const boundary = host.flowAuthority.evaluateBoundary.bind(host.flowAuthority);
  t.mock.method(host.flowAuthority, 'evaluateBoundary', input =>
    input.operation === 'filesystem.read' && input.targetResource === 'bill.ts'
      ? { allowed: false, code: 'READ_DENIED' } : boundary(input));
  const denied = await send('/callers price.ts#double');
  assert.equal(denied.code, 'AUTHORITY_DENIED');
  assert.equal(denied.receipt, undefined);
  assert.ok(!JSON.stringify(denied).includes('gross'));
});

test('route and file paths like /references/v2 are not intercepted as caller slash commands', () => {
  for (const prose of [
    'Fix the /references/v2 endpoint handler',
    'Open /definition/schema.json and validate it',
    'Check /callers/index.ts for typos',
    'List /affected-tests/report.xml artifacts',
  ]) {
    assert.equal(parseCallerQuery(prose), null, prose);
  }
  // Explicit commands with whitespace, EOL, or non-path punctuation remain reserved.
  for (const reserved of ['/references', '/references ../bad.ts#x', 'Explain /callers x', '/callers:private']) {
    assert.deepEqual(parseCallerQuery(reserved), { valid: false }, reserved);
  }
});

test('concurrent distinct caller queries serialize cleanly within their deadline instead of failing pending', async (t) => {
  const { root, write } = fixture(t);
  write('math.ts', 'export function triple(x: number) { return x * 3; }');
  write('use.ts', "import { triple } from './math'; export const out = () => triple(4);");
  const service = createEditPrecheck();
  t.after(() => service.closeWorkspace(root));
  const [warm, a, b, c] = await Promise.all([
    service.warmWorkspace(root),
    service.findWorkspaceCallers({ workspaceRoot: root, symbol: 'double' }),
    service.findWorkspaceCallers({ workspaceRoot: root, symbol: 'triple' }),
    service.findWorkspaceCallers({ workspaceRoot: root, symbol: 'gross' }),
  ]);
  assert.equal(warm.status, 'READY');
  assert.equal(a.ok, true, a.reason);
  assert.equal(b.ok, true, b.reason);
  assert.equal(c.ok, true, c.reason);
  assert.equal(a.report.total, 1);
  assert.equal(b.report.total, 1);
  assert.equal(c.report.total, 0);
});
