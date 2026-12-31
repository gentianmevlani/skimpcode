import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { exec } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { consumeRepairLimit, editHookTurn } from '../src/edit-hook-turn.mjs';
import { acquireEditHook, checkTool } from '../src/edit-hook.mjs';
import { applyWorkspaceEdits, warmWorkspace, closeWorkspace } from '../src/edit-precheck.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('one native proposal waits locally for warmup and refuses intervening writes', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-local-poll-')));
  const path = join(root, 'api.ts');
  const before = 'export const n = 1;\n';
  const input = {
    hook_event_name: 'PreToolUse',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: path, content: 'export const n = "wrong";\n' },
  };
  writeFileSync(path, before);
  writeFileSync(join(root, 'consumer.ts'), "import {n} from './api'; const ok:number=n;");
  writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"skipLibCheck":true,"types":[]}}');
  t.after(async () => {
    await closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  });
  await warmWorkspace(root);
  const turn = editHookTurn(root);
  // Start a different request in the same tick to exercise a busy worker.
  const warming = warmWorkspace(root, ['consumer.ts']);
  const denied = await checkTool(root, input, turn);
  await warming;
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /TS2322/);
  const result = turn.finish();
  assert.ok(result.localPolls > 0);
  assert.equal(result.checks, 1);
  assert.equal(result.rejected, 1);
  assert.equal(result.pending, 0);
  assert.equal(readFileSync(path, 'utf8'), before);

  const raced = editHookTurn(root);
  const nextWarmup = warmWorkspace(root, ['consumer.ts']);
  const checking = checkTool(root, input, raced);
  writeFileSync(path, 'export const n = 5;\n');
  const veto = await checking;
  await nextWarmup;
  assert.equal(veto.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(raced.finish().unconfirmed, true);
  assert.equal(raced.finish().rejected, 0);
  assert.equal(readFileSync(path, 'utf8'), 'export const n = 5;\n');
});

test('the first edit in a cold project waits for the type checker instead of being refused', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-cold-')));
  writeFileSync(join(root, 'api.ts'), 'export const n = 1;\n');
  writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"skipLibCheck":true,"types":[]}}');
  t.after(async () => {
    await closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  });
  // A large project takes far longer than the two seconds one edit is polled for.
  const send = Worker.prototype.postMessage;
  let first = true;
  t.mock.method(Worker.prototype, 'postMessage', function (message, ...rest) {
    if (!first || message?.op !== 'check') return send.call(this, message, ...rest);
    first = false;
    setTimeout(() => send.call(this, message, ...rest), 3_000);
  });
  const propose = (content, turn) => checkTool(root, {
    hook_event_name: 'PreToolUse', cwd: root, tool_name: 'Write', tool_input: { file_path: join(root, 'new.ts'), content },
  }, turn);
  const turn = editHookTurn(root);
  assert.deepEqual(await propose('export const m: number = 1;\n', turn), {});
  assert.equal(turn.finish().pending, 0);
  // Waiting is not waving through: a wrong edit is still refused.
  const denied = await propose('export const m: number = "wrong";\n', editHookTurn(root));
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /TS2322/);
});

test('CLI relay denies bad proposals without mutating disk or granting native tool permissions', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-clihook-')));
  const file = join(root, 'api.ts');
  const before = 'export const n=1;\n';
  writeFileSync(file, before);
  writeFileSync(join(root, 'consumer.ts'), "import {n} from './api'; const ok:number=n;");
  writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"skipLibCheck":true}}');
  await warmWorkspace(root);
  let hook = await acquireEditHook(root, 0);
  t.after(async () => {
    hook.release();
    await closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  });
  async function relay(tool_name, tool_input, cwd = root) {
    for (let i = 0; i < 20; i++) {
      const result = await new Promise((resolve, reject) => {
        const child = exec(hook.command, { cwd: root, env: { ...hook.env } }, (error, out) => {
          if (error) return reject(error);
          try {
            resolve(JSON.parse(out));
          } catch (e) {
            reject(e);
          }
        });
        child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd }));
      });
      if (!result.hookSpecificOutput?.permissionDecisionReason.includes('DIAGNOSTICS_PENDING')) return result;
      await wait(30);
    }
    assert.fail('hook never became ready');
  }
  const edit = { file_path: file, old_string: '1', new_string: '"wrong"' };
  const patch =
    '*** Begin Patch\n*** Update File: api.ts\n@@\n-export const n=1;\n+export const n="wrong";\n*** End Patch';
  for (const [tool, input] of [
    ['Edit', edit],
    ['Write', { file_path: 'api.ts', content: 'export const n="wrong";' }],
    [
      'MultiEdit',
      {
        file_path: file,
        edits: [
          { old_string: '1', new_string: '3' },
          { old_string: '3', new_string: '"wrong"' },
        ],
      },
    ],
    ['apply_patch', { command: patch }],
  ]) {
    const result = await relay(tool, input);
    assert.equal(result.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(result.hookSpecificOutput.permissionDecisionReason, /consumer.ts.*TS2322/);
    assert.equal(hook.finish().code, 'NEW_DIAGNOSTICS');
    hook.release();
    hook = await acquireEditHook(root, 0);
  }
  assert.deepEqual(await relay('Edit', { ...edit, new_string: '2' }), {});
  assert.equal(hook.finish().code, 'NATIVE_EDIT_UNVERIFIED');
  hook.release();
  hook = await acquireEditHook(root, 0);
  assert.deepEqual(await relay('apply_patch', { command: patch.replace('"wrong"', '8') }), {});
  assert.equal(hook.finish().code, 'NATIVE_EDIT_UNVERIFIED');
  for (const item of [
    { ...edit, file_path: join(root, '..', 'outside.ts') },
    { ...edit, old_string: 'missing' },
  ]) {
    hook.release();
    hook = await acquireEditHook(root, 0);
    assert.equal((await relay('Edit', item)).hookSpecificOutput?.permissionDecision, 'deny');
  }
  assert.equal(readFileSync(file, 'utf8'), before);
  hook.release();
  assert.equal(existsSync(hook.env.SKIMPCODE_EDIT_SOCKET), false);
  assert.equal((await relay('Edit', edit)).hookSpecificOutput?.permissionDecision, 'deny');
});

async function turnFixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-turn-hook-')));
  const source = 'export const n=1;\n';
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('api.ts', source);
  write('consumer.ts', "import {n} from './api'; const ok:number=n;");
  write('tsconfig.json', '{"compilerOptions":{"skipLibCheck":true}}');
  const leases = [];
  t.after(async () => {
    for (const lease of leases) lease.release();
    (await acquireEditHook(root, 0)).release();
    await closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  });
  await warmWorkspace(root);
  async function acquire(onLimit) {
    const hook = await acquireEditHook(root, 60000, onLimit);
    leases.push(hook);
    async function check(tool_name, tool_input) {
      const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: root });
      for (let i = 0; i < 6; i++) {
        const socket = createConnection({ path: hook.env.SKIMPCODE_EDIT_SOCKET });
        socket.end(input);
        let text = '';
        for await (const chunk of socket) text += chunk;
        const verdict = JSON.parse(text).hookSpecificOutput;
        if (!verdict?.permissionDecisionReason?.includes('DIAGNOSTICS_PENDING')) return verdict;
        await wait(30);
      }
      assert.fail('Reached pending limit');
    }
    return { ...hook, check, propose: (file_path, content) => check('Write', { file_path, content }) };
  }
  return { root, source, write, acquire, invalid: source.replace('1', '"bad"'), valid: source.replace('1', '2') };
}

test('a pending native write blocks other leases and host writers until publication or release', async t => {
  const { root, acquire, valid, write } = await turnFixture(t);
  const first = await acquire();
  const second = await acquire();
  const apply = () => applyWorkspaceEdits({
    workspaceRoot: root, edits: [{ path: 'other.txt', before: null, after: 'done' }],
  });
  assert.equal(await first.propose('api.ts', valid), undefined);
  assert.equal((await second.propose('other.txt', 'wait')).permissionDecision, 'deny');
  assert.equal((await apply()).code, 'WORKSPACE_BUSY');
  assert.equal(existsSync(join(root, 'other.txt')), false);
  write('api.ts', valid);
  assert.equal((await apply()).status, 'APPLIED');
  assert.equal(first.finish().ok, true);
  const third = await acquire();
  assert.equal(await third.propose('more.txt', 'abandoned'), undefined);
  third.release();
  const last = await acquire();
  assert.equal(await last.propose('more.txt', 'ready'), undefined);
  write('more.txt', 'ready');
  assert.equal(last.finish().ok, true);
});

test('external edits invalidate native success even with exact target bytes', async t => {
  const { acquire, root, valid, write, source } = await turnFixture(t);
  for (const [file, text] of [
    ['consumer.ts', "import {n} from './api'; const value: string = n;"],
    ['extra.ts', 'const value: number = "wrong";'],
    ['api.islx', 'invalid contract'],
    ['specs/api.ts.contract.json', '{}'],
  ]) {
    write('api.ts', source);
    write('consumer.ts', "import {n} from './api'; const ok:number=n;");
    await warmWorkspace(root);
    const hook = await acquire();
    assert.equal(await hook.propose('api.ts', valid), undefined);
    write('api.ts', valid);
    if (file.startsWith('specs/')) mkdirSync(join(root, 'specs'));
    write(file, text);
    const report = hook.finish();
    assert.equal(report.code, 'NATIVE_EDIT_UNVERIFIED', file);
    assert.equal(report.unconfirmed, true);
    assert.equal(report.repaired, 0);
    assert.equal(report.proofs, undefined);
    assert.deepEqual(report.paths, ['api.ts']);
    assert.equal(JSON.stringify(report).includes(text), false);
    hook.release();
    rmSync(join(root, file));
  }
});

test('native readback permits only the checked nested file and removal', async t => {
  const { root, write, acquire } = await turnFixture(t);
  for (const drift of [false, true]) {
    write('old.ts', 'export const n = 1;\n');
    await warmWorkspace(root);
    const hook = await acquire();
    const command = '*** Begin Patch\n*** Delete File: old.ts\n*** Add File: src/new.ts\n+export const n = 2;\n*** End Patch';
    assert.equal(await hook.check('apply_patch', { command }), undefined);
    rmSync(join(root, 'old.ts'));
    mkdirSync(join(root, 'src'));
    write('src/new.ts', 'export const n = 2;\n');
    if (drift) write('src/unrelated.ts', 'const broken: number = "x";');
    const report = hook.finish();
    assert.equal(report.ok, !drift, JSON.stringify(report));
    assert.equal(report.unconfirmed, drift);
    hook.release();
    rmSync(join(root, 'src'), { recursive: true });
  }
});

test('a rejected native edit requires matching, nonempty and exact publication to count as repaired', async (t) => {
  const { acquire, source, invalid, valid, write } = await turnFixture(t);
  const hook = await acquire();
  assert.equal((await hook.propose('api.ts', invalid)).permissionDecision, 'deny');
  assert.equal(await hook.propose('notes.txt', 'ok'), undefined);
  write('notes.txt', 'ok');
  await hook.propose('api.ts', source);
  const refusal = hook.finish();
  assert.equal(refusal.ok, false);
  assert.equal(refusal.repaired, 0);
  assert.equal(refusal.code, 'NEW_DIAGNOSTICS');
  assert.equal(refusal.changed, true);
  assert.deepEqual(refusal.paths, ['api.ts', 'notes.txt']);
  assert.deepEqual(refusal.targets, [
    { path: 'api.ts', beforeSha256: sha256(source), afterSha256: sha256(source) },
    { path: 'notes.txt', beforeSha256: null, afterSha256: sha256('ok') },
  ]);
  assert.deepEqual(Object.keys(refusal.diagnostics[0]).sort(), ['code', 'column', 'line', 'path']);
  assert.equal(refusal.diagnostics[0].path, 'consumer.ts');
  assert.equal(refusal.diagnostics[0].code, 2322);
  hook.release();
  const retry = await acquire();
  assert.equal(retry.env.SKIMPCODE_EDIT_SOCKET, hook.env.SKIMPCODE_EDIT_SOCKET);
  assert.equal((await retry.propose('api.ts', invalid)).permissionDecision, 'deny');
  assert.equal(await retry.propose('api.ts', valid), undefined);
  write('api.ts', valid);
  const result = retry.finish();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.rejected, 1);
  assert.equal(result.repaired, 1);
  assert.deepEqual(result.targets, [{ path: 'api.ts', beforeSha256: sha256(source), afterSha256: sha256(valid) }]);
  assert.equal(result.unconfirmed, false);
  assert.deepEqual(result.rejectionCodes, ['NEW_DIAGNOSTICS']);
  assert.equal(result.changed, true);
  assert.equal(result.checks, 2 + result.pending);
  assert.deepEqual(hook.finish(), refusal);
});

test('missing, substituted and rolled back native writes cannot earn a repair', async (t) => {
  const { acquire, source, invalid, valid, write } = await turnFixture(t);
  for (const replacement of [null, 'export const n=4;\n', source]) {
    write('api.ts', source);
    const hook = await acquire();
    assert.equal((await hook.propose('api.ts', invalid)).permissionDecision, 'deny');
    assert.equal(await hook.propose('api.ts', valid), undefined);
    if (replacement === source) {
      write('api.ts', valid);
      assert.equal(await hook.propose('api.ts', source), undefined);
    }
    if (replacement !== null) write('api.ts', replacement);
    const result = hook.finish();
    assert.equal(result.ok, false);
    assert.equal(result.repaired, 0);
    assert.equal(result.code, replacement === source ? 'NEW_DIAGNOSTICS' : 'NATIVE_EDIT_UNVERIFIED');
    assert.equal(result.unconfirmed, replacement !== source);
    assert.deepEqual(result.targets, [
      { path: 'api.ts', beforeSha256: sha256(source), afterSha256: sha256(replacement ?? source) },
    ]);
    hook.release();
  }
});

test('three deterministic rejections stop one native turn even if the proposed content changes, without affecting a concurrent CLI', async (t) => {
  const { acquire, invalid, write } = await turnFixture(t);
  const notifications = [];
  const [blocked, other] = await Promise.all([acquire((code) => notifications.push(code)), acquire()]);
  assert.notEqual(blocked.env.SKIMPCODE_EDIT_SOCKET, other.env.SKIMPCODE_EDIT_SOCKET);
  for (let i = 0; i < 3; i++) {
    const result = await blocked.propose('api.ts', invalid.replace('bad', 'bad' + i));
    assert.equal(result.permissionDecision, 'deny');
    assert.match(result.permissionDecisionReason, i === 2 ? /REPAIR_LIMIT/ : /NEW_DIAGNOSTICS/);
  }
  assert.match((await blocked.propose('other.txt', 'ok')).permissionDecisionReason, /REPAIR_LIMIT/);
  assert.deepEqual(notifications, ['REPAIR_LIMIT']);
  assert.equal(await other.propose('other.txt', 'ok'), undefined);
  write('other.txt', 'ok');
  assert.equal(other.finish().ok, true);
  assert.equal(other.finish().checks, 1);
  const result = blocked.finish();
  assert.equal(result.code, 'REPAIR_LIMIT');
  assert.equal(result.rejected, 3);
  assert.deepEqual(result.rejectionCodes, Array(3).fill('NEW_DIAGNOSTICS'));
  assert.equal(result.unconfirmed, false);
  assert.equal(result.changed, false);
  assert.equal(result.repaired, 0);
});

test('a multi-target denial remains unresolved if only part of the proposal is repaired', async (t) => {
  const { acquire, valid, write } = await turnFixture(t);
  const hook = await acquire();
  const command =
    '*** Begin Patch\n*** Update File: api.ts\n@@\n-export const n=1;\n+export const n="wrong";\n*** Add File: notes.txt\n+note\n*** End Patch';
  assert.equal((await hook.check('apply_patch', { command })).permissionDecision, 'deny');
  assert.equal(await hook.propose('api.ts', valid), undefined);
  write('api.ts', valid);
  const result = hook.finish();
  assert.equal(result.code, 'NEW_DIAGNOSTICS');
  assert.equal(result.repaired, 0);
});

test('an edit outside the folder is refused without failing the rest of the job or disclosing the path', async (t) => {
  const { acquire, root, valid, write } = await turnFixture(t);
  const hook = await acquire();
  assert.equal((await hook.propose('../outside.txt', 'no')).permissionDecision, 'deny');
  assert.equal((await hook.propose('.git/config', 'no')).permissionDecision, 'deny');
  assert.equal(await hook.propose('api.ts', valid), undefined);
  write('api.ts', valid);
  assert.deepEqual(hook.declined(), [join(root, '..', 'outside.txt'), join(root, '.git/config')]);
  const result = hook.finish();
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.paths, ['api.ts']);
  assert.equal(JSON.stringify(result).includes('outside'), false);
  assert.equal(existsSync(join(root, '..', 'outside.txt')), false);

  const only = await acquire();
  assert.equal((await only.propose('../outside.txt', 'no')).permissionDecision, 'deny');
  assert.deepEqual([only.finish().ok, only.finish().checks], [true, 0]);
});

test('a refused configuration edit does not block the next file or fail the job', async (t) => {
  const { acquire, valid, write } = await turnFixture(t);
  const hook = await acquire();
  assert.match((await hook.propose('package.json', '{}')).permissionDecisionReason, /CONFIG_EDIT/);
  assert.equal(await hook.propose('api.ts', valid), undefined);
  write('api.ts', valid);
  const result = hook.finish();
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual([result.checks, result.paths], [1, ['api.ts']]);
});

test('a refused edit outside the folder does not excuse an unresolved type error', async (t) => {
  const { acquire, invalid } = await turnFixture(t);
  const hook = await acquire();
  assert.equal((await hook.propose('../outside.txt', 'no')).permissionDecision, 'deny');
  assert.equal((await hook.propose('api.ts', invalid)).permissionDecision, 'deny');
  assert.equal(hook.finish().code, 'NEW_DIAGNOSTICS');
});

test('pending and stale responses have a separate bound and cannot trigger deterministic escalation', async (t) => {
  const { root, source, valid } = await turnFixture(t);
  for (const [status, code] of [
    ['PENDING', 'DIAGNOSTICS_PENDING'],
    ['STALE', 'STALE'],
  ]) {
    const notifications = [];
    const turn = editHookTurn(root, (code) => notifications.push(code));
    const edits = [{ path: 'api.ts', before: source, after: valid }];
    for (let i = 0; i < 6; i++) {
      assert.equal(turn.begin(edits), null);
      const issue = turn.record(edits, { ok: false, status, code, reason: 'Retry' });
      assert.equal(issue?.code, i === 5 ? code : undefined);
    }
    assert.equal(turn.begin(edits).code, code);
    assert.deepEqual(notifications, [code]);
    const report = turn.finish();
    assert.equal(report.ok, false);
    assert.equal(report.pending, 6);
    assert.equal(report.unconfirmed, false);
    assert.deepEqual(report.rejectionCodes, []);
    assert.equal(report.rejected, 0);
    assert.equal(report.code, code);
  }
});

test('a stale check bars escalation even when followed by three genuine diagnostic rejections', async (t) => {
  const { root, source, invalid } = await turnFixture(t);
  const signals = [];
  const turn = editHookTurn(root, (code) => signals.push(code));
  const edits = [{ path: 'api.ts', before: source, after: invalid }];
  for (const status of ['STALE', 'REJECTED', 'REJECTED', 'REJECTED']) {
    assert.equal(turn.begin(edits), null);
    const code = status === 'STALE' ? 'STALE' : 'NEW_DIAGNOSTICS';
    turn.record(edits, { ok: false, status, code, reason: 'Retry' });
  }
  const report = turn.finish();
  assert.equal(report.code, 'STALE');
  assert.deepEqual(signals, ['STALE']);
  assert.deepEqual(report.rejectionCodes, Array(3).fill('NEW_DIAGNOSTICS'));
  assert.deepEqual(report.targets, [{ path: 'api.ts', beforeSha256: sha256(source), afterSha256: sha256(source) }]);
});

async function contractFixture(t) {
  const { root, write, acquire } = await turnFixture(t);
  const fn = 'export function double(x:number):number { return x * 2; }';
  write('double.ts', fn);
  write(
    'double.islx.json',
    JSON.stringify({
      fnName: 'double',
      params: ['x'],
      normativeContract: {
        preconditions: ['input.x >= 0', 'input.x <= 10000'],
        postconditions: ['result.value == input.x * 2'],
      },
      independentTestVectors: [
        { args: [3], expected: 6 },
        { args: [9], expected: 18 },
      ],
    }),
  );
  await warmWorkspace(root, ['double.ts']);
  return { root, write, acquire, fn };
}

test('ISLX rejection returns a contract defect and never authorizes a write', async (t) => {
  const { root, acquire, fn } = await contractFixture(t);
  const hook = await acquire();
  const denial = await hook.propose('double.ts', fn.replace('x * 2', 'x * 3'));
  assert.equal(denial.permissionDecision, 'deny');
  const result = hook.finish();
  assert.equal(result.ok, false);
  assert.equal(result.rejected, 1, JSON.stringify(result));
  assert.ok(result.code && result.code !== 'NEW_DIAGNOSTICS');
  assert.ok(denial.permissionDecisionReason.includes(result.code));
  assert.equal(readFileSync(join(root, 'double.ts'), 'utf8'), fn);
});

test('only the final changed disk revision can retain native proof metadata', async (t) => {
  const { acquire, fn, root, write } = await contractFixture(t);
  const corrected = fn.replace('x * 2', 'x + x');
  const missing = await acquire();
  assert.equal(await missing.propose('double.ts', corrected), undefined);
  assert.equal(missing.finish().code, 'NATIVE_EDIT_UNVERIFIED');
  assert.equal(missing.finish().proofs, undefined);
  missing.release();

  const replaced = await acquire();
  assert.equal(await replaced.propose('double.ts', corrected), undefined);
  write('double.ts', corrected);
  rmSync(join(root, 'double.islx.json'));
  // An independently published change without a sidecar cannot inherit the
  // proof for the prior checked revision, even when it typechecks.
  const other = fn.replace('x * 2', 'x + 1');
  assert.equal(await replaced.propose('double.ts', other), undefined);
  write('double.ts', other);
  const result = replaced.finish();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.changed, true);
  assert.equal(result.proofs, undefined);
});

test('unobserved disk changes between a veto and retry cannot complete a repair', async (t) => {
  const { acquire, invalid, valid, write } = await turnFixture(t);
  const hook = await acquire();
  assert.equal((await hook.propose('api.ts', invalid)).permissionDecision, 'deny');
  write('api.ts', 'export const n=12;\n');
  assert.equal((await hook.propose('api.ts', valid)).permissionDecision, 'deny');
  const r = hook.finish();
  assert.equal(r.ok, false);
  assert.equal(r.repaired, 0);
  assert.equal(r.code, 'NATIVE_EDIT_UNVERIFIED');
});

test('returning to the refused baseline cannot count an earlier successful change as a repair', async (t) => {
  const { acquire, valid, invalid, write } = await turnFixture(t);
  const hook = await acquire();
  const publish = async (content) => {
    assert.equal(await hook.propose('api.ts', content), undefined);
    write('api.ts', content);
  };
  await publish(valid);
  assert.equal((await hook.propose('api.ts', invalid)).permissionDecision, 'deny');
  await publish('export const n=9;\n');
  await publish(valid);
  const result = hook.finish();
  assert.equal(result.changed, true);
  assert.equal(result.ok, false);
  assert.equal(result.repaired, 0);
  assert.equal(result.code, 'NEW_DIAGNOSTICS');
});

test('a disk mismatch supersedes the repair limit while preserving the deterministic rejection evidence', async (t) => {
  const { acquire, invalid, write } = await turnFixture(t);
  const hook = await acquire();
  for (let i = 0; i < 3; i++) assert.equal((await hook.propose('api.ts', invalid)).permissionDecision, 'deny');
  write('api.ts', invalid);
  const report = hook.finish();
  assert.equal(report.ok, false);
  assert.equal(report.changed, true);
  assert.equal(report.unconfirmed, true);
  assert.deepEqual(report.rejectionCodes, Array(3).fill('NEW_DIAGNOSTICS'));
  assert.equal(report.code, 'NATIVE_EDIT_UNVERIFIED');
});

test('native evidence hashes observed UTF-8 bytes, including creation, empty files and deletion', async (t) => {
  const { root, write, acquire } = await turnFixture(t);
  const text = 'Pañuelo 🔍\r\n';
  write('remove.txt', text);
  const hook = await acquire();
  assert.equal(await hook.propose('empty.txt', ''), undefined);
  write('empty.txt', '');
  assert.equal(
    await hook.check('apply_patch', { command: '*** Begin Patch\n*** Delete File: remove.txt\n*** End Patch' }),
    undefined,
  );
  rmSync(join(root, 'remove.txt'));
  const report = hook.finish();
  assert.equal(report.ok, true);
  assert.deepEqual(report.targets, [
    { path: 'empty.txt', beforeSha256: null, afterSha256: sha256('') },
    { path: 'remove.txt', beforeSha256: sha256(text), afterSha256: null },
  ]);
  assert.equal(JSON.stringify(report).includes('Pañuelo'), false);
});

test('a no-op replacement preserves the original hash and cannot earn edit credit', async (t) => {
  const { write, acquire } = await turnFixture(t);
  write('note.txt', 'unchanged');
  const hook = await acquire();
  assert.equal(
    await hook.check('Edit', { file_path: 'note.txt', old_string: 'changed', new_string: 'changed' }),
    undefined,
  );
  const report = hook.finish();
  assert.equal(report.changed, false);
  assert.equal(report.ok, false);
  assert.equal(report.code, 'NO_CHANGES');
  assert.deepEqual(report.targets, [
    { path: 'note.txt', beforeSha256: sha256('unchanged'), afterSha256: sha256('unchanged') },
  ]);
});

test('partial native publication binds the bytes that reached disk, including absent targets', async (t) => {
  const { write, acquire } = await turnFixture(t);
  const hook = await acquire();
  const command = '*** Begin Patch\n*** Add File: one.txt\n+first\n*** Add File: two.txt\n+second\n*** End Patch';
  assert.equal(await hook.check('apply_patch', { command }), undefined);
  write('one.txt', 'first\n');
  const report = hook.finish();
  assert.equal(report.ok, false);
  assert.equal(report.unconfirmed, true);
  assert.equal(report.code, 'NATIVE_EDIT_UNVERIFIED');
  assert.deepEqual(report.targets, [
    { path: 'one.txt', beforeSha256: null, afterSha256: sha256('first\n') },
    { path: 'two.txt', beforeSha256: null, afterSha256: null },
  ]);
});

test('an unreadable target is never represented as deleted or allowed to hide other observed targets', async (t) => {
  const { write, acquire } = await turnFixture(t);
  const hook = await acquire();
  assert.equal(await hook.propose('binary.txt', 'bytes'), undefined);
  write('binary.txt', 'bytes');
  assert.equal(await hook.propose('other.txt', 'readable'), undefined);
  write('binary.txt', Buffer.from([0xff]));
  write('other.txt', 'readable');
  const report = hook.finish();
  assert.equal(report.unconfirmed, true);
  assert.equal(report.code, 'NATIVE_EDIT_UNVERIFIED');
  assert.deepEqual(report.paths, ['binary.txt', 'other.txt']);
  assert.deepEqual(report.targets, [{ path: 'other.txt', beforeSha256: null, afterSha256: sha256('readable') }]);
});

test('stale, malformed and uncheckable proposals cannot become verification-driven escalation', async (t) => {
  const { root, source, valid, acquire } = await turnFixture(t);
  for (const [tool, input, code] of [
    ['apply_patch', { command: '*** Begin Patch\n*** Update File: missing.txt\n@@\n-x\n+y\n*** End Patch' }, 'STALE'],
    ['apply_patch', { command: 'invalid' }, 'EDIT_CHECK_UNAVAILABLE'],
    ['Unsupported', {}, 'EDIT_CHECK_UNAVAILABLE'],
  ]) {
    const signals = [];
    const hook = await acquire((c) => signals.push(c));
    for (let i = 0; i < 3; i++) assert.equal((await hook.check(tool, input)).permissionDecision, 'deny');
    assert.equal(hook.finish().code, code);
    assert.deepEqual(hook.finish().rejectionCodes, []);
    assert.deepEqual(signals, []);
    hook.release();
  }
  const edits = [{ path: 'api.ts', before: source, after: valid }];
  for (const code of [
    'STALE',
    'AUTHORITY_DENIED',
    'UNSUPPORTED_CONTRACT_SOURCE',
    'VERIFIER_GAMING_CONTRACT_WEAKENED',
    'REPAIR_LIMIT',
  ]) {
    const hook = editHookTurn(root);
    for (let i = 0; i < 3; i++) {
      hook.begin(edits);
      hook.record(edits, { ok: false, status: 'REJECTED', code, reason: 'Denied' });
    }
    assert.equal(hook.finish().ok, false);
    assert.notEqual(hook.finish().code, 'REPAIR_LIMIT');
    assert.equal(hook.finish().rejected, 0);
  }
});

test('native regional refusals stop at the repair limit without authorizing a higher tier', async t => {
  const { acquire, root, source, write } = await turnFixture(t);
  const large = source + '// ' + 'padding'.repeat(10000) + '\nconst amount: number = 42;\n';
  write('api.ts', large);
  assert.equal((await warmWorkspace(root)).status, 'READY');
  const hook = await acquire();
  for (let i = 0; i < 3; i++) {
    const rejected = await hook.propose('api.ts', large.replace('= 42;', "= 'bad" + i + "';"));
    assert.equal(rejected.permissionDecision, 'deny');
    assert.match(rejected.permissionDecisionReason, i < 2 ? /changed region/ : /REPAIR_LIMIT/);
  }
  const report = hook.finish();
  assert.equal(report.code, 'REPAIR_LIMIT');
  assert.equal(report.rejected, 3);
  assert.equal(report.unconfirmed, false);
  assert.equal(report.changed, false);
  assert.equal(consumeRepairLimit(root, report), false);
  assert.equal(readFileSync(join(root, 'api.ts'), 'utf8'), large);
});

test('native replay is vetoed without poisoning an exact published edit', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-replay-')));
  const path = join(root, 'notes.txt');
  t.after(async () => {
    await closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  });
  for (const [tool_name, tool_input, after] of [
    ['Edit', { file_path: path, old_string: 'old', new_string: 'new' }, 'new\n'],
    ['Edit', { file_path: path, old_string: 'old', new_string: 'old!' }, 'old!\n'],
    ['apply_patch', { command: '*** Begin Patch\n*** Update File: notes.txt\n@@\n-old\n+new\n*** End Patch' }, 'new\n'],
  ]) {
    const input = { hook_event_name: 'PreToolUse', cwd: root, tool_name, tool_input };
    for (const published of [true, false]) {
      writeFileSync(path, 'old\n');
      const turn = editHookTurn(root);
      assert.deepEqual(await checkTool(root, input, turn), {});
      if (published) writeFileSync(path, after);
      const { hookSpecificOutput: veto } = await checkTool(root, { ...input, tool_use_id: 'next' }, turn);
      assert.equal(veto.permissionDecision, 'deny');
      assert.match(veto.permissionDecisionReason, published ? /ALREADY_APPLIED/ : /NATIVE_EDIT_UNVERIFIED/);
      const report = turn.finish();
      assert.equal(report.ok, published);
      assert.equal(report.checks, 1);
      assert.equal(report.rejected, 0);
      assert.equal(readFileSync(path, 'utf8'), published ? after : 'old\n');
    }
  }
});

test('a patch may name files by their full path inside the project, and nowhere else', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-full-path-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'a.txt'), 'old\n*** Update File: /x\n');
  const patch = (path) => ({
    hook_event_name: 'PreToolUse', cwd: root, tool_name: 'apply_patch',
    tool_input: { command: `*** Begin Patch\n*** Update File: ${path}\n*** Move to: ${join(root, 'b.txt')}\n@@\n-old\n+new\n *** Update File: /x\n*** End Patch` },
  });
  const turn = editHookTurn(root);
  assert.deepEqual(await checkTool(root, patch(join(root, 'a.txt')), turn), {});
  rmSync(join(root, 'a.txt'));
  writeFileSync(join(root, 'b.txt'), 'new\n*** Update File: /x\n');
  assert.deepEqual(turn.finish().paths.sort(), ['a.txt', 'b.txt']);
  assert.equal(turn.finish().ok, true);
  const outside = await checkTool(root, patch('/etc/hosts'), editHookTurn(root));
  assert.equal(outside.hookSpecificOutput.permissionDecision, 'deny');
});
