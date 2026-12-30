import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { canonicalJson, normalizeSigningKeyPair, sha256Hex } from '../../sdk/src/receipt.mjs';
import { applyWorkspaceEdits, closeWorkspace, precheckWorkspaceEdits, warmWorkspace } from '../src/edit-precheck.mjs';
import { repairLabFor } from '../src/repair-lab.mjs';

const file = 'cost.ts';
const formula = (expression) => 'export function cost(x: number, y: number) { return ' + expression + '; }';
const good = formula('x + y');
const bad = formula('x - y');
const checks = [[2, 3, 5], [3, 0, 3], [0, 1, 1]];
const contract = JSON.stringify({
  fnName: 'cost', params: ['x', 'y'],
  normativeContract: {
    preconditions: ['input.x >= 0', 'input.x <= 100', 'input.y >= 0', 'input.y <= 100'],
    postconditions: ['result.value == input.x + input.y'],
  },
  independentTestVectors: checks.map(([x,y,expected]) => ({ args: [x,y], expected })),
});

function setup(t, text = bad) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-lab-')));
  t.after(async () => {
    await closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  });
  const write = (path, value) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof value === 'string' ? value : JSON.stringify(value));
  };
  write(file, text);
  write('tsconfig.json', { compilerOptions: { strict: true, skipLibCheck: true, types: [] } });
  const host = {
    workspaceRoot: root,
    runtime: { signingKeyPair: normalizeSigningKeyPair() },
    liveBindings: { leaseExpiresAtMs: Date.now() + 60_000 },
    flowAuthority: { evaluateBoundary: () => ({ allowed: true }) },
  };
  const lab = repairLabFor(host);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const keyId = sha256Hex(publicKeyPem).slice(0, 16);
  const signed = data => {
    const body = { ...data, keyId };
    return { ...body, signature: sign(null, Buffer.from(canonicalJson(body)), privateKey).toString('base64') };
  };
  const id = 'g_0123456789ab';
  const guardPath = '.islx/ratchet/guards/' + id + '.json';
  const guard = (examples = checks, overrides = {}) => {
    write('.islx/trusted-keys.json', { keys: [{ keyId, publicKeyPem }] });
    const record = signed({
      schema: 'islx.behavior-guard/v1', id, file, exportName: 'cost', status: 'active',
      probes: examples.map(([x, y, value]) => ({ args: [x, y], expected: { value }, kind: 'witness' })),
      commit: 'STAGED', ...overrides,
    });
    write(guardPath, record);
    return record;
  };
  const preview = (filePath = file) => lab.previewShadowRepair({ filePath });
  const check = async (before, after, apply = false) => {
    const run = apply ? applyWorkspaceEdits : precheckWorkspaceEdits;
    const request = { workspaceRoot: root, edits: [{ path: file, before, after }] };
    for (let poll = 0; poll < 40; poll++) {
      const result = await run(request);
      if (result.code !== 'DIAGNOSTICS_PENDING') return result;
    }
    assert.fail('language worker did not finish');
  };
  return { root, host, lab, write, read: path => readFileSync(join(root,path),'utf8'), preview, check, guard, signed, guardPath, id };
}

test('workspace preview proves a witnessed fix through independent examples, SMT, Wasm and TS without publishing', async t => {
  const p = setup(t);
  p.write('cost.islx.json', contract);
  assert.equal((await p.preview()).code, 'SHADOW_MODE_DISABLED');
  p.lab.setEnabled(true);
  const result = await p.lab.previewShadowRepair({ filePath: file, source: good });
  assert.equal(result.preview?.status, 'VERIFIED', JSON.stringify(result));
  assert.equal(result.preview.beforeExpression, 'x - y');
  assert.equal(result.preview.afterExpression, 'x + y');
  assert.equal(result.preview.tier, 'PROVEN_DUAL_SMT');
  assert.equal(result.preview.tests, 3);
  assert.equal(result.preview.writtenToDisk, false);
  assert.equal(result.state.reuseCounts.totalReuses, 0);
  assert.equal(p.read(file), bad);
  assert.equal(p.lab.getState().counts.localGuards, 0);
});

test('ordinary edits and standalone checks do not retain private probes for the lab', async t => {
  const { verifiedRepairVectors } = await import('../src/edit-contracts.mjs');
  const p = setup(t);
  p.write('cost.islx.json', contract);
  await warmWorkspace(p.root, [file]);
  const applied = await p.check(bad, good, true);
  assert.ok(applied.ok);
  assert.equal(verifiedRepairVectors(applied.evidence[0]), undefined);
  p.lab.setEnabled(true);
  const preview = await p.check(good, formula('y + x'));
  assert.ok(preview.ok);
  assert.equal(verifiedRepairVectors(preview.evidence[0]), undefined);
});

test('reopening the same project resets enforcement even without revisiting Settings', async t => {
  const p = setup(t, good);
  p.guard();
  const { createWorkspaceHost } = await import('../src/index.mjs');
  const stateDir = mkdtempSync(join(tmpdir(), 'skimp-lab-state-'));
  const host = await createWorkspaceHost({
    workspaceRoot: p.root, stateDir, signingKeyPair: normalizeSigningKeyPair(), loadEcosystem: false,
  });
  t.after(async () => {
    await host.close();
    rmSync(stateDir, { recursive: true, force: true });
  });
  await host.openProject(p.root);
  const lab = await host.getRepairLab();
  lab.setEnabled(true);
  lab.setEnforced(true);
  await host.openProject(p.root);
  assert.equal(lab.getState().enabled, false);
  await warmWorkspace(p.root, [file]);
  assert.equal((await p.check(good, bad)).ok, true);
});

test('signed guard replay checks every probe, rejects regression before write and pins trust through session', async t => {
  const p = setup(t, good);
  p.guard();
  p.lab.setEnabled(true);
  assert.equal(p.lab.getState().counts.activeGuards, 1);
  await warmWorkspace(p.root, [file]);
  assert.equal((await p.check(good, bad)).ok, true, 'shadow mode alone cannot veto');
  assert.equal(p.lab.setEnforced(true).enforced, true);
  p.write(p.guardPath, '{}');
  p.write('.islx/trusted-keys.json', { keys: [] });
  const rejected = await p.check(good, bad, true);
  assert.equal(rejected.code, 'RATCHET_REGRESSION');
  assert.equal(rejected.status, 'REJECTED');
  assert.equal(rejected.acceptance, undefined);
  assert.equal(p.read(file), good);
  assert.equal((await p.check(good, formula('y + x'), true)).ok, true);
  assert.equal(p.lab.getState().ratchet.blocked, 1);
});

test('signed guard without a sidecar can verify a bounded preview but cannot confer formal proof', async t => {
  const p = setup(t);
  p.guard();
  p.lab.setEnabled(true);
  const result = await p.preview();
  assert.equal(result.preview?.tier, 'PINNED_PROBES', JSON.stringify(result));
  assert.equal(result.preview.afterExpression, 'x + y');
  assert.equal(result.preview.failedBefore, 2);
  assert.deepEqual(result.preview.witness, { args: [0, 1], expected: 1, actual: -1 });
  assert.equal(p.read(file), bad);
});

test('tampering cannot activate a guard and signed revocation removes only its own obligation', async t => {
  const p = setup(t);
  const record = p.guard();
  p.write(p.guardPath, { ...record, status: 'pending' });
  assert.equal(p.lab.setEnabled(true).counts.invalidGuards, 1);
  assert.equal(p.lab.setEnforced(true).enforced, false);
  assert.equal((await p.preview()).code, 'INVALID_GUARDS');
  p.lab.setEnabled(false);
  p.write(p.guardPath, record);
  p.write('.islx/ratchet/revocations/' + p.id + '.json', p.signed({ guardId: p.id, reason: 'changed requirement' }));
  const state = p.lab.setEnabled(true);
  assert.equal(state.counts.revokedGuards, 1);
  assert.equal(state.counts.activeGuards, 0);
  assert.equal((await p.preview()).code, 'NO_SPEC');
});

test('pending guard, missing export, linked paths, denied reads and expired sessions never supply a patch', async t => {
  const p = setup(t);
  p.guard(checks, { status: 'pending' });
  assert.equal(p.lab.setEnabled(true).counts.pendingGuards, 1);
  assert.equal((await p.preview()).code, 'NO_SPEC');
  p.lab.setEnabled(false);
  p.guard();
  p.lab.setEnabled(true);
  p.write(file, bad.replace('cost', 'other'));
  assert.equal((await p.preview()).code, 'GUARD_TARGET_MISSING');
  symlinkSync(join(p.root,file), join(p.root, 'link.ts'));
  for (const path of ['link.ts', '../cost.ts', '/cost.ts', '.git/hidden.ts']) {
    assert.equal((await p.preview(path)).ok, false);
  }
  p.host.flowAuthority.evaluateBoundary = () => ({ allowed: false });
  assert.equal((await p.preview()).code, 'AUTHORITY_DENIED');
  p.host.liveBindings.leaseExpiresAtMs = 0;
  assert.equal((await p.preview()).code, 'PROJECT_EXPIRED');
});

test('a witnessed publication teaches a parameter-independent skill, previews never promote themselves', async t => {
  const p = setup(t);
  p.write('cost.islx.json', contract);
  p.lab.setEnabled(true);
  await warmWorkspace(p.root, [file]);
  assert.equal((await p.check(bad, good)).ok, true);
  assert.equal(p.lab.getState().counts.active, 0);
  assert.equal((await p.check(bad, good, true)).ok, true);
  assert.equal(p.lab.getState().counts.active, 1);
  assert.equal(p.lab.getState().counts.localGuards, 1);
  p.write('fee.ts', bad.replace('cost', 'fee').replaceAll('x', 'a').replace('eaport','export').replaceAll('y','b'));
  p.write('fee.islx.json', contract.replace('cost','fee').replaceAll('input.x','input.a').replaceAll('input.y','input.b')
    .replace('["x","y"]','["a","b"]'));
  const reuse = await p.preview('fee.ts');
  assert.equal(reuse.preview?.afterExpression, 'a + b', JSON.stringify(reuse));
  assert.equal(reuse.preview.route, 'learned');
  assert.equal(reuse.state.reuseCounts.totalReuses, 1);
  assert.equal(p.lab.getState().counts.localGuards, 1);
  p.write('cost.islx.json', contract + ' ');
  assert.equal((await p.preview('fee.ts')).preview.route, 'algebra');
  assert.equal(p.lab.getState().counts.invalidated, 1);
});

test('no reuse across checkout changes or after close', async t => {
  const a = setup(t);
  const b = setup(t);
  a.guard();
  a.lab.setEnabled(true);
  assert.equal(b.lab.getState().enabled, false);
  a.host.workspaceRoot = b.root;
  assert.equal((await a.preview()).ok, false);
  assert.equal(repairLabFor(a.host).getState().enabled, false);
  await closeWorkspace(b.root);
  assert.equal(repairLabFor(b.host).getState().enabled, false);
});

test('native previews require confirmed publication before learning, and stale reports cannot teach', async t => {
  const { nativePublication, consumePublication } = await import('../src/edit-publication.mjs');
  const { precheckNativeEdits } = await import('../src/edit-precheck.mjs');
  const p = setup(t);
  p.write('cost.islx.json', contract);
  p.lab.setEnabled(true);
  await warmWorkspace(p.root, [file]);
  const native = nativePublication(p.root);
  t.after(() => native.release());
  const request = { workspaceRoot: p.root, edits: [{ path: file, before: bad, after: good }] };
  let checked;
  for (let i = 0; i < 40; i++) {
    checked = await precheckNativeEdits(request, native);
    if (checked.code !== 'DIAGNOSTICS_PENDING') break;
  }
  assert.ok(checked.ok, JSON.stringify(checked));
  const report = {};
  native.bind(report);
  assert.equal(p.lab.getState().counts.active, 0);
  p.write(file, good);
  assert.equal(consumePublication(report), true);
  assert.equal(p.lab.getState().counts.active, 1);
  assert.equal(consumePublication(report), false);
  assert.equal(p.lab.getState().counts.localGuards, 1);
});

test('two agreeing examples do not authorize a guessed floor fix', async t => {
  const p = setup(t, formula('Math.floor(x) + y'));
  p.guard([[1.7, 0, 2], [3.8, 2, 6]]);
  p.lab.setEnabled(true);
  const result = await p.preview();
  assert.equal(result.code, 'ABSTAIN_AMBIGUOUS');
  assert.equal(result.preview, undefined);
  assert.equal(p.lab.getState().rollingTelemetry.abstainAmbiguousWitnesses.count, 1);
  assert.ok(result.witness.args.length);
  assert.equal(p.lab.getState().rollingTelemetry.abstainAmbiguousWitnesses.witnesses[0].probeArgs, null);
});

test('invalid, symlinked or unsupported guard data fails closed', async t => {
  const p = setup(t);
  p.guard(checks, { probes: [{ args: [2, 3], expected: { threw: true } }] });
  assert.equal(p.lab.setEnabled(true).counts.invalidGuards, 1);
  p.lab.setEnabled(false);
  p.guard();
  symlinkSync(join(p.root, p.guardPath), join(p.root, '.islx/ratchet/guards/g_0123456789ee.json'));
  assert.equal(p.lab.setEnabled(true).counts.invalidGuards, 1);
});

test('revoked signing keys cannot validate a preview or silently clear the gate', async t => {
  const p = setup(t);
  p.guard();
  const trust = '.islx/trusted-keys.json';
  const keys = JSON.parse(p.read(trust)).keys;
  keys[0].revokedAt = new Date().toISOString();
  p.write(trust, { keys });
  assert.equal(p.lab.setEnabled(true).counts.revokedSigners, 1);
  assert.equal((await p.preview()).code, 'SIGNER_REVOKED');
  assert.equal(p.lab.setEnforced(true).enforced, true);
  await warmWorkspace(p.root, [file]);
  assert.equal((await p.check(bad, good, true)).code, 'SIGNER_REVOKED');
  assert.equal(p.read(file), bad);
});

test('tagged primitive guard values preserve undefined, negative zero and NaN', async t => {
  const p = setup(t, formula('x || y'));
  const tag = __darwinTag => ({ __darwinTag });
  p.guard([[tag('undefined'), 4, 4], [tag('NaN'), 4, tag('NaN')], [tag('-0'), 4, tag('-0')], [0, 4, 0]]);
  assert.equal(p.lab.setEnabled(true).counts.activeGuards, 1);
  assert.equal((await p.preview()).preview?.afterExpression, 'x ?? y');
});

test('disabling while a preview is in progress cannot leave evidence or a visible result', async t => {
  const p = setup(t);
  p.guard();
  p.lab.setEnabled(true);
  const pending = p.preview();
  p.lab.setEnabled(false);
  p.lab.setEnabled(true);
  assert.equal((await pending).code, 'STALE');
  assert.equal(p.lab.getState().verifiedPreviews, 0);
  assert.equal(p.lab.getState().rollingTelemetry.totalObservations, 0);
});

test('lost read access during a history lookup suppresses even the disagreement witness', async t => {
  const p = setup(t, formula('Math.floor(x) + y'));
  p.write('cost.islx.json', JSON.stringify({
    ...JSON.parse(contract),
    independentTestVectors: [{ args:[1.7,0], expected:2 }, { args:[3.8,2], expected:6 }],
  }));
  p.lab.setEnabled(true);
  const pending = p.preview();
  p.host.flowAuthority.evaluateBoundary = () => ({allowed:false});
  const result = await pending;
  assert.equal(result.code, 'STALE');
  assert.equal(result.witness, undefined);
  assert.equal(result.state.rollingTelemetry.abstainAmbiguousWitnesses.count, 0);
});

test('a reopened checkout cannot inherit the guard policy from an earlier lease', async t => {
  const p = setup(t);
  p.guard();
  p.lab.setEnabled(true);
  p.lab.setEnforced(true);
  p.host.liveBindings = { ...p.host.liveBindings };
  const replacement = repairLabFor(p.host);
  assert.equal(replacement.getState().enabled, false);
  assert.equal((await p.preview()).code, 'SHADOW_MODE_DISABLED');
  assert.equal(p.lab.setEnabled(true).enabled, false);
});

test('Ratchet keeps contract-derived probes even when a broad postcondition admits a regression', async t => {
  const p = setup(t);
  p.write('cost.islx.json', JSON.stringify({
    ...JSON.parse(contract),
    normativeContract: { ...JSON.parse(contract).normativeContract, postconditions: ['result.value >= 0'] },
    independentTestVectors: [{ args: [1, 1], expected: 2 }, { args: [2, 2], expected: 4 }],
  }));
  p.lab.setEnabled(true);
  await warmWorkspace(p.root, [file]);
  assert.equal((await p.check(bad, good, true)).ok, true);
  const narrow = formula('x + x');
  assert.equal((await p.check(good, narrow)).ok, true);
  assert.equal(p.lab.setEnforced(true).enforced, true);
  assert.equal((await p.check(good, narrow, true)).code, 'RATCHET_REGRESSION');
  assert.equal(p.read(file), good);
});

test('two-step learned repairs require a fresh destination proof, and never teach themselves', async t => {
  const p = setup(t, formula('x * 3 + y'));
  const spec = (fnName, op) => ({
    ...JSON.parse(contract), fnName,
    normativeContract: { ...JSON.parse(contract).normativeContract,
      postconditions: ['result.value == input.x * 7 ' + op + ' input.y'] },
    independentTestVectors: [[1,0], [0,3], [2,1]].map(([x,y]) => ({
      args:[x,y], expected: 7*x + (op === '+' ? y : -y),
    })),
  });
  p.write('cost.islx.json', spec('cost', '+'));
  const student = formula('x * 3 + y').replace('cost','fee');
  p.write('fee.ts', student);
  p.write('fee.islx.json', spec('fee', '-'));
  p.lab.setEnabled(true);
  assert.equal((await p.preview('fee.ts')).code, 'NO_VERIFIED_CANDIDATE');
  await warmWorkspace(p.root, [file]);
  assert.ok((await p.check(p.read(file), formula('x * 7 + y'), true)).ok);
  const response = await p.preview('fee.ts');
  assert.equal(response.preview?.route, 'composed', response.code);
  assert.equal(response.preview.tier, 'PROVEN_DUAL_SMT');
  assert.equal(response.preview.afterExpression, 'x * 7 - y');
  assert.equal(response.state.reuseCounts.composed, 1);
  assert.equal(response.state.reuseCounts.totalReuses, 1);
  assert.equal(response.state.counts.localGuards, 1);
  assert.equal(p.read('fee.ts'), student);
  const mismatch = spec('fee','-');
  mismatch.normativeContract.postconditions = ['result.value == input.x * 7 + input.y'];
  p.write('fee.islx.json', mismatch);
  assert.equal((await p.preview('fee.ts')).ok, false);
  assert.equal(p.lab.getState().reuseCounts.totalReuses, 1);
});

test('after restart a signed model turn supplies a fresh preview without sharing the teacher or promoting a session skill', async t => {
  const { createWorkspaceHost } = await import('../src/index.mjs');
  const p = setup(t, formula('x * 3 + y'));
  const stateDir = mkdtempSync(join(tmpdir(), 'skimp-lab-ledger-'));
  const fixed = formula('x * 7 + y');
  const student = 'export function quote(days: number, fee: number) { return days * 13 + fee; }';
  const spec = (fnName, x, y) => ({
    fnName, params: [x,y],
    normativeContract: {
      preconditions: [x,y].flatMap(k => ['input.'+k+' >= 0','input.'+k+' <= 100']),
      postconditions: ['result.value == input.'+x+' * 7 + input.'+y],
    },
    independentTestVectors: [{args:[2,4], expected:18}, {args:[13,5], expected:96}],
  });
  p.write('cost.islx.json', spec('cost','x','y'));
  p.write('quote.ts', student);
  p.write('quote.islx.json', spec('quote','days','fee'));
  let host, calls = 0;
  const options = {
    workspaceRoot: p.root, stateDir, signingKeyPair: normalizeSigningKeyPair(), loadEcosystem: false,
    providers: { 'claude-code': async () => {
      calls++;
      return { text:'fixture', tokensUsed:10, proposedEdits:[{path:file,content:fixed}] };
    } },
  };
  async function open() {
    await host?.close();
    host = await createWorkspaceHost(options);
    assert.ok((await host.openProject(p.root)).ok);
    await warmWorkspace(p.root, [file,'quote.ts']);
    return host.getRepairLab();
  }
  t.after(async () => {
    await host?.close();
    rmSync(stateDir, {recursive:true, force:true});
  });
  const cold = await open();
  const check = lab => lab.previewShadowRepair({ filePath:'quote.ts' });
  cold.setEnabled(true);
  assert.equal((await check(cold)).code, 'NO_VERIFIED_CANDIDATE');
  cold.setEnabled(false);
  const send = (command,payload) => host.handleBridgeCommand({type:'workspace.'+command,payload});
  const chat = await send('createConversation', {providerId:'claude-code', modelId:'claude-opus-4-6'});
  const id = chat.conversation.conversationId;
  const teacher = await send('sendMessage', {conversationId:id, prompt:'Repair cost.ts'});
  assert.equal(teacher.turn?.repairLesson?.status, 'promoted', teacher.reason);
  const lab = await open();
  assert.equal((await check(lab)).code, 'SHADOW_MODE_DISABLED');
  lab.setEnabled(true);
  const seq = host.runtime.stateRuntime.seq;
  const result = await check(lab);
  assert.equal(result.preview?.route, 'history', result.code);
  assert.equal(result.preview.tier, 'PROVEN_DUAL_SMT');
  assert.equal(result.preview.writtenToDisk, false);
  assert.match(result.preview.afterExpression, /days \* 7/);
  assert.doesNotMatch(JSON.stringify(result), /cost\.ts|claude-opus|Repair cost|x \* 7/);
  assert.equal(result.state.reuseCounts.history, 1);
  assert.equal(result.state.reuseCounts.totalReuses, 1);
  assert.equal(result.state.counts.active, 0);
  assert.equal(result.state.counts.localGuards, 0);
  assert.equal(host.runtime.stateRuntime.seq, seq);
  const miss = async () => assert.equal((await check(lab)).code, 'NO_VERIFIED_CANDIDATE');
  const active = host.conversations.get(host.activeConversationId);
  active.locks = { scope:['quote.ts'] };
  await miss();
  active.locks = {};
  p.write('cost.ts',fixed + ' ');
  await miss();
  p.write('cost.ts',fixed);
  const actor = host.defaultAuthority.actor;
  host.defaultAuthority = { ...host.defaultAuthority, actor:'other-user' };
  await miss();
  host.defaultAuthority = { ...host.defaultAuthority, actor };
  assert.equal((await check(lab)).preview.route, 'history');
  host.conversations.get(id).archivedAt = new Date().toISOString();
  await miss();
  assert.equal(p.read('quote.ts'), student);
  assert.equal(calls, 1);
  assert.equal(lab.setEnabled(false).reuseCounts.history, 0);
});

const caller = "import { tail } from './tail';\n" +
  'export function cost(xs: number[], n: number) {\n' +
  '  return { front: xs.slice(0, xs.length - n), back: tail(xs, n) };\n}';
const helper = 'export function tail(xs: number[], n: number) { return xs.slice(xs.length - n); }';
const clamp = text => text.replace('xs.length - n', 'Math.max(0, xs.length - n)');
function moduleFixture(t) {
  const p = setup(t, caller);
  p.write('tail.ts', helper);
  const group = {
    repairGroup: 'split', deps: ['tail.ts'], probes: [
      { args: [[2, 4, 6], 4], expected: { value: { front: [], back: [2, 4, 6] } } },
      { args: [[2, 4, 6], 1], expected: { value: { front: [2, 4], back: [6] } } },
      { args: [[], 1], expected: { value: { front: [], back: [] } } },
    ],
  };
  p.guard([], group);
  return { ...p, group };
}

test('module graph repairs caller and dependency together when neither fix alone passes a new probe', async t => {
  const p = moduleFixture(t);
  assert.equal(p.lab.setEnabled(true).counts.activeGuards, 1);
  p.lab.setEnforced(true);
  const result = await p.preview();
  assert.ok(result.ok, result.code);
  const { preview } = result;
  assert.equal(preview.tier, 'MODULE_PROBES');
  assert.equal(preview.failedBefore, 1);
  assert.equal(preview.tests, 3);
  assert.equal(preview.necessaryFiles, 2);
  assert.deepEqual(preview.witness.actual, { front: [2, 4], back: [6] });
  assert.deepEqual(preview.changes.map(c => c.path).sort(), [file, 'tail.ts']);
  execFileSync('git', ['apply', '--check', '--no-index', '-'], { cwd: p.root, input: preview.patch });
  const edits = preview.changes.map(change => {
    const before = p.read(change.path);
    const after = before.slice(0, change.start) + change.after + before.slice(change.end);
    assert.equal(before, change.path === file ? caller : helper);
    assert.equal(after, clamp(before));
    assert.equal(sha256Hex(after), change.proposalHash);
    return { path: change.path, before, after };
  });
  assert.equal(preview.writtenToDisk, false);
  assert.ok(!JSON.stringify(result.state).includes('slice('));
  const apply = async edits => {
    for (let i = 0; i < 40; i++) {
      const response = await applyWorkspaceEdits({ workspaceRoot: p.root, edits });
      if (response.code !== 'DIAGNOSTICS_PENDING') return response.code;
    }
  };
  assert.equal(await apply(edits), 'APPLIED');
  assert.equal((await p.preview('tail.ts')).code, 'ALREADY_PASSING');
  assert.equal(await apply([{ path: 'tail.ts', before: clamp(helper), after: helper }]), 'RATCHET_REGRESSION');
  assert.equal(p.read('tail.ts'), clamp(helper));
  assert.equal(p.lab.getState().counts.localGuards, 0);
});

test('module graph rejects unsigned imports, missing dependencies and revoked read access', async t => {
  const p = moduleFixture(t);
  p.guard([], { ...p.group, deps: [] });
  p.lab.setEnabled(true);
  assert.equal((await p.preview()).code, 'UNSUPPORTED_GRAPH');
  p.lab.setEnabled(false);
  p.guard([], p.group);
  p.lab.setEnabled(true);
  p.host.flowAuthority.evaluateBoundary = ({ targetResource }) => ({ allowed: targetResource !== 'tail.ts' });
  assert.equal((await p.preview()).code, 'AUTHORITY_DENIED');
  p.host.flowAuthority.evaluateBoundary = () => ({ allowed: true });
  const stale = p.preview();
  p.write('tail.ts', helper + '\n');
  assert.equal((await stale).code, 'STALE');
  rmSync(join(p.root, 'tail.ts'));
  assert.equal((await p.preview()).code, 'GUARD_TARGET_MISSING');
});

test('module probes distinguish undefined, absent and null, isolate state and deny host APIs', async t => {
  const p = setup(t, 'let calls = 0; export function cost(v: object) { calls++; return { calls, v }; }');
  const group = { repairGroup: 'record', deps: [], probes: [
    { a: { __darwinTag: 'undefined' } }, { a: null }, {},
  ].map(v => ({ args: [v], expected: { value: { v, calls: 1 } } })) };
  p.guard([], group);
  p.lab.setEnabled(true);
  assert.equal((await p.preview()).code, 'ALREADY_PASSING');
  p.write(file, 'export function cost(v: object) { return { calls: 1, v: {} }; }');
  assert.equal((await p.preview()).code, 'NO_VERIFIED_CANDIDATE');
  p.write(file, 'export function cost(v: object) { return { v, calls: typeof process === "undefined" && typeof fetch === "undefined" && typeof require("node:fs") === "undefined" ? 1 : 2 }; }');
  assert.equal((await p.preview()).code, 'UNSUPPORTED_GRAPH');
  p.write(file, 'export function cost(v: object) { while (true) {} }');
  assert.equal((await p.preview()).code, 'MODULE_UNVERIFIED');
});

test('module guard requires explicit signed grouping and canonical paths', async t => {
  const p = moduleFixture(t);
  for (const overrides of [{ deps: ['../tail.ts'] }, { repairGroup: undefined }, { deps: ['tail.test.ts'] },
    { deps: ['tail.ts', 'tail.ts'] }, { deps: ['.islx/settings.ts'] }]) {
    p.guard([], { ...p.group, ...overrides });
    assert.equal(p.lab.setEnabled(true).counts.invalidGuards, 1);
    p.lab.setEnabled(false);
  }
});

test('module graph refuses ambiguous resolution and unsigned imports even when a sibling is signed', async t => {
  const p = moduleFixture(t);
  p.lab.setEnabled(true);
  p.write('tail.js', 'export const tail = () => [];');
  assert.equal((await p.preview()).code, 'UNSUPPORTED_GRAPH');
  rmSync(join(p.root, 'tail.js'));
  p.write('tail.ts', "export { tail } from './other';");
  p.write('other.ts', helper);
  p.lab.setEnabled(false);
  const other = p.signed({
    schema: 'islx.behavior-guard/v1', id: 'g_123456789abc', file: 'other.ts', exportName: 'tail', status: 'active',
    repairGroup: p.group.repairGroup, deps: [], probes: [
      { args: [[1,2], 2], expected: { value: [1,2] } }, { args: [[1,2], 1], expected: { value: [2] } },
    ],
  });
  p.write('.islx/ratchet/guards/' + other.id + '.json', other);
  assert.equal(p.lab.setEnabled(true).counts.activeGuards, 2);
  assert.equal((await p.preview()).code, 'UNSUPPORTED_GRAPH');
});

test('module probes allow type-only declarations without executing or editing them', async t => {
  const p = moduleFixture(t);
  p.guard([], { ...p.group, deps: ['tail.ts', 'types.d.ts'] });
  p.write('types.d.ts', 'export type Callback = Function;');
  p.write(file, "import type { Callback } from './types.d.ts';\n" + clamp(caller));
  p.write('tail.ts', clamp(helper));
  assert.equal(p.lab.setEnabled(true).counts.activeGuards, 1);
  assert.equal((await p.preview()).code, 'ALREADY_PASSING');
  p.write(file, "import './types.d.ts';\n" + clamp(caller));
  assert.equal((await p.preview()).code, 'UNSUPPORTED_GRAPH');
});

test('module guard replay rejects a new resolution target and stale untouched imports', async t => {
  const p = moduleFixture(t);
  p.write(file, clamp(caller));
  p.write('tail.ts', clamp(helper));
  p.lab.setEnabled(true);
  p.lab.setEnforced(true);
  const { repairSession } = await import('../src/proof-ratchet.mjs');
  const session = repairSession(p.root);
  const shadow = await session.check([{ path: 'tail.js', before: null, after: 'export const tail = () => [];' }], []);
  assert.equal(shadow.code, 'RATCHET_UNVERIFIED');
  const batch = await session.check([{ path: file, before: clamp(caller), after: clamp(caller) + '\n' }], []);
  assert.equal(batch.code, undefined);
  assert.equal(batch.current(), true);
  p.write('tail.ts', helper);
  assert.equal(batch.current(), false);
});

test('module probes coordinate signed exports, preserve CRLF and keep guest throws separate from undefined', async t => {
  const source = name => [
    'export function ' + name + '(target: any, ...parts: object[]) {',
    '  Object.assign(target, ...parts);',
    '  return target;',
    '}', '',
  ].join('\r\n');
  const p = setup(t, source('cost'));
  p.write('merge.ts', source('merge'));
  const group = {
    repairGroup: 'merge', deps: [],
    probes: [
      { args: [null, { x: 2 }], expected: { value: { x: 2 } } },
      { args: [{ y: true }, { x: 2 }], expected: { value: { y: true, x: 2 } } },
    ],
  };
  p.guard([], group);
  const sibling = p.signed({ schema: 'islx.behavior-guard/v1', id: 'g_123456789abc', file: 'merge.ts',
    exportName: 'merge', status: 'active', ...group });
  p.write('.islx/ratchet/guards/' + sibling.id + '.json', sibling);
  assert.equal(p.lab.setEnabled(true).counts.activeGuards, 2);
  const result = await p.preview();
  assert.ok(result.ok, result.code);
  assert.equal(result.preview.witness.threw, true);
  assert.equal(result.preview.necessaryFiles, 2);
  assert.equal(result.preview.failedBefore, 2);
  for (const change of result.preview.changes) assert.equal(change.after, 'target = Object(target);\r\n  ');
  execFileSync('git', ['apply', '--check', '--no-index', '-'], { cwd: p.root, input: result.preview.patch });
  p.write(file, 'export function cost() { throw new Error("private"); }');
  p.lab.setEnabled(false);
  p.guard([], { ...group, probes: group.probes.map(g => ({ ...g, expected: { value: { __darwinTag: 'undefined' } } })) });
  p.lab.setEnabled(true);
  const refused = await p.preview();
  assert.equal(refused.code, 'NO_VERIFIED_CANDIDATE');
  assert.ok(!JSON.stringify(refused).includes('private'));
});
test('opted-in ascension admits after independent agreement and stays preview-only', async t=>{
  const {operatorHistory}=await import('../src/ascension.mjs');
  const main="import { read } from './line'; export function cost(x: {total:number}|null) {return read(x) || 9;}";
  const p=setup(t,main);
  p.write('line.ts','export function read(x:{total:number}|null) {return x.total;}');
  p.guard([],{repairGroup:'line',deps:['line.ts'],probes:[[null,9],[{total:0},0],[{total:1},1]]
    .map(([x,value])=>({args:[x],expected:{value}}))});
  const history=operatorHistory(join(p.root,'.history'),p.host.runtime.signingKeyPair);
  let calls=0, disagree=true;
  p.host.options={ascension:{history,teacher:async()=>{
    calls++;
    return {model:'test',promptTokens:1,completionTokens:1,patch:{caller:'read(x) ?? 9',dependency:'x?.total'}};
  },oracle:async files=>({failureIndices:disagree ? [] : [
    ...(!files.get('line.ts').includes('?.')?[0]:[]),...(!files.get(file).includes('??')?[1]:[])]})}};
  p.lab.setEnabled(true);
  p.lab.setEnforced(true);
  assert.equal((await p.preview()).code,'ORACLE_DISAGREEMENT');
  assert.equal(calls,0);
  disagree=false;
  const learned=await p.preview();
  assert.equal(learned.preview?.ascension.route,'taught',JSON.stringify(learned));
  assert.equal((await p.preview()).preview.ascension.calls,0);
  assert.equal(calls,1);
  assert.equal(history.list().length,1);
  assert.equal(p.read(file),main);
});
