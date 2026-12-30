import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { createEditPrecheck } from '../src/edit-precheck.mjs';

// Hold requests at the transport and advance only the host clock. A released
// request still builds a real TypeScript baseline, even on a busy test runner.
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'skimp-warmup-'));
  const path = 'api.ts';
  const before = 'export const price: number = "old";';
  writeFileSync(join(root, path), before);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, types: [], lib: ['ES5'], skipLibCheck: true },
  }));
  const service = createEditPrecheck({ recoveryMs: 1_000 });
  const sent = [];
  const send = Worker.prototype.postMessage;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Worker.prototype, 'postMessage', function (message, ...rest) {
    if (message?.op !== 'check') return send.call(this, message, ...rest);
    const received = [];
    sent.push({
      worker: this,
      received,
      progress: (progress, more) => this.emit('message', { id: message.id, progress, ...more }),
      release: () => {
        const observe = reply => {
          if (reply.id !== message.id) return;
          if (Object.hasOwn(reply, 'progress')) received.push(reply.progress);
          else this.off('message', observe);
        };
        this.on('message', observe);
        send.call(this, message, ...rest);
      },
    });
  });
  t.after(async () => {
    await service.closeWorkspace(root);
    assert.equal(readFileSync(join(root, path), 'utf8'), before);
    rmSync(root, { recursive: true, force: true });
  });
  return {
    sent,
    tick: ms => t.mock.timers.tick(ms),
    warm: () => service.warmWorkspace(root),
    preview: () => service.precheckWorkspaceEdits({
      workspaceRoot: root, edits: [{ path, before, after: before + '\nexport const extra: boolean = 2;' }],
    }),
    apply: () => service.applyWorkspaceEdits({
      workspaceRoot: root, edits: [{ path, before, after: 'export const price = 2;' }],
    }),
  };
}

test('startup progress keeps one shared baseline alive beyond the stall interval', async t => {
  const { sent, tick, warm } = setup(t);
  const first = warm();
  tick(700);
  sent[0].progress(12);
  tick(700);
  const second = warm();
  assert.equal(sent.length, 1);
  sent[0].progress(20);
  tick(700);
  sent[0].release();
  const result = await first;
  assert.equal(result.status, 'READY');
  assert.equal(result.baselineErrors, 1);
  assert.deepEqual(await second, result);
});

test('the compiler reports increasing work only during warmup and preserves baseline errors', async t => {
  const { sent, warm, preview } = setup(t);
  const ready = warm();
  sent[0].release();
  assert.equal((await ready).baselineErrors, 1);
  const work = sent[0].received;
  assert.ok(work.length > 0);
  assert.ok(work.every((n, i) => Number.isSafeInteger(n) && n > (work[i - 1] ?? 0)));
  const checking = preview();
  sent[1].release();
  let checked = await checking;
  assert.deepEqual(sent[1].received, []);
  // A busy host may have deferred the already completed answer.
  if (checked.status === 'PENDING') checked = await preview();
  assert.equal(checked.status, 'REJECTED');
  assert.deepEqual(checked.diagnostics.map(d => [d.code, d.line]), [[2322, 2]]);
});

test('stale, repeated and invalid progress cannot rescue a stalled worker or complete a check', async t => {
  const { sent, tick, warm } = setup(t);
  const result = warm();
  tick(400);
  sent[0].progress(12);
  tick(800);
  for (const value of [12, 11, -5, 12.1, '15', NaN, Infinity, null]) sent[0].progress(value);
  sent[0].progress(13, { id: 0 });
  sent[0].progress(13, { status: 'READY' });
  tick(200);
  const retry = warm();
  assert.equal(sent.length, 2);
  assert.notEqual(sent[1].worker, sent[0].worker);
  sent[1].release();
  assert.equal((await result).code, 'LANGUAGE_UNAVAILABLE');
  assert.equal((await retry).status, 'READY');
});

test('ongoing progress cannot keep startup alive past its total limit', async t => {
  const { sent, tick, warm } = setup(t);
  const result = warm();
  for (let n = 1; n <= 4; n++) {
    tick(700);
    sent[0].progress(n);
  }
  tick(200);
  const retry = warm();
  assert.equal(sent.length, 2);
  assert.notEqual(sent[1].worker, sent[0].worker);
  assert.equal((await result).code, 'LANGUAGE_UNAVAILABLE');
  tick(1_000);
  assert.equal((await retry).code, 'LANGUAGE_UNAVAILABLE');
});

test('edit progress cannot extend the 100 ms deadline or the original recovery interval', async t => {
  const { sent, tick, warm, apply } = setup(t);
  const pending = apply();
  tick(50);
  sent[0].progress(10);
  tick(50);
  assert.equal((await pending).code, 'DIAGNOSTICS_PENDING');
  tick(800);
  sent[0].progress(12);
  tick(100);
  const retry = warm();
  assert.equal(sent.length, 2);
  assert.notEqual(sent[1].worker, sent[0].worker);
  tick(1_000);
  assert.equal((await retry).code, 'LANGUAGE_UNAVAILABLE');
});
