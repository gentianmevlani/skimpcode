import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, realpathSync, rmSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { createEditPrecheck } from '../src/edit-precheck.mjs';

const api = 'export const n = 1;\n';
const client = "import {n} from './api'; export const x: number = n;\n";
const proposed = "export const n = 'one';\n";
const change = (after, path = 'api.ts', before = api) => ({ path, before, after });
function fixture(
  t,
  options,
  config = { strict: true, skipLibCheck: true, target: 'ES2022', moduleResolution: 'node' },
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-edit-')));
  const service = createEditPrecheck(options);
  const write = (name, text) => writeFileSync(join(root, name), text);
  if (config) write('tsconfig.json', JSON.stringify({ compilerOptions: config }));
  write('api.ts', api);
  write('client.ts', client);
  t.after(async () => {
    await service.closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    write,
    read: (name) => readFileSync(join(root, name), 'utf8'),
    warm: (paths = []) => service.warmWorkspace(root, paths),
    close: () => service.closeWorkspace(root),
    apply: (edits, opts = {}) => service.applyWorkspaceEdits({ workspaceRoot: root, edits, ...opts }),
    check: (edits) => service.precheckWorkspaceEdits({ workspaceRoot: root, edits }),
  };
}

// A slow CI worker may miss the deadline. A retry is always a new explicit request.
async function retry(run) {
  for (let i = 0; i < 200; i++) {
    const result = await run();
    if (result.status !== 'PENDING') return result;
    await wait(25);
  }
  assert.fail('no completed diagnostics');
}

test('only new errors reach the caller, rejected overlays restore and successful writes become the next baseline', async (t) => {
  const f = fixture(t);
  f.write('old.ts', 'const old: string = 1;\n');
  assert.equal((await f.warm()).baselineErrors, 1);
  const bad = await retry(() => f.apply([change(proposed)]));
  assert.equal(bad.code, 'NEW_DIAGNOSTICS');
  assert.deepEqual(
    bad.diagnostics.map((d) => [d.path, d.code, d.line]),
    [['client.ts', 2322, 1]],
  );
  assert.ok(bad.proposedVersions['api.ts'] > bad.baseVersions['api.ts']);
  assert.equal(f.read('api.ts'), api);
  const good = await retry(() => f.check([change(api + '// valid')]));
  assert.equal(good.status, 'CHECKED');
  assert.equal(f.read('api.ts'), api);
  const fixed = client.replace('number', 'string');
  const batch = await retry(() => f.apply([change(proposed), change(fixed, 'client.ts', client)]));
  assert.equal(batch.status, 'APPLIED', batch.reason);
  assert.equal(batch.warm, true);
  assert.equal(batch.functionalCorrectness, 'UNVERIFIED');
  assert.equal(f.read('client.ts'), fixed);
  const regression = await retry(() => f.apply([change(api, 'api.ts', proposed)]));
  assert.equal(regression.code, 'NEW_DIAGNOSTICS');
  assert.ok(regression.revision > batch.revision);
  assert.equal(f.read('api.ts'), proposed);
});

test('diagnostic multiset tolerates moved old errors, counts new duplicates and reports syntax errors', async (t) => {
  const f = fixture(t);
  const old = 'const broken: number = "x";';
  f.write('old.ts', old);
  await f.warm();
  const shifted = await retry(() => f.check([change('\n' + old, 'old.ts', old)]));
  assert.equal(shifted.ok, true);
  const more = await retry(() => f.check([change(old + '\n{' + old + '}', 'old.ts', old)]));
  assert.equal(more.count, 1);
  assert.equal(more.diagnostics[0].line, 2);
  assert.equal((await retry(() => f.check([change('export const n = ;')]))).status, 'REJECTED');
});

test('a new nested file resolves in an unsaved batch and deletion breaks the importer', async (t) => {
  const f = fixture(t);
  await f.warm();
  const edits = [change(api, 'src/lib.ts', null), change(client.replace('./api', './src/lib'), 'client.ts', client)];
  const added = await retry(() => f.apply(edits));
  assert.equal(added.status, 'APPLIED', added.reason);
  assert.equal(f.read('src/lib.ts'), api);
  await f.warm();
  const deleted = await retry(() => f.apply([change(null, 'src/lib.ts', api)]));
  assert.equal(deleted.diagnostics[0]?.code, 2307, JSON.stringify(deleted));
  assert.equal(f.read('src/lib.ts'), api);
});

test('revalidates dependency edits, user cancellation, lost authority and stale proposals', async (t) => {
  const f = fixture(t);
  await f.warm();
  const edits = [change('export const n = 3;')];
  assert.equal((await f.apply(edits, { signal: AbortSignal.abort() })).code, 'CANCELLED');
  assert.equal((await retry(() => f.apply(edits, { checkAuthority: () => false }))).code, 'AUTHORITY_DENIED');
  const inflight = f.apply(edits);
  const changed = client.replace('number', '1');
  f.write('client.ts', changed);
  const result = await inflight;
  assert.ok(['PENDING', 'STALE', 'REJECTED'].includes(result.status), JSON.stringify(result));
  assert.equal((await retry(() => f.apply(edits))).code, 'NEW_DIAGNOSTICS');
  f.write('api.ts', api + '// owner');
  assert.equal((await f.apply(edits)).status, 'STALE');
  assert.equal(f.read('api.ts'), api + '// owner');
});

test('a missed deadline cannot publish later, concurrent checks serialize, and close discards cached work', async (t) => {
  const f = fixture(t);
  const edits = [change(api + '// later')];
  const first = f.apply(edits, { timeoutMs: 0 });
  assert.equal((await f.apply(edits)).code, 'WORKSPACE_BUSY');
  assert.equal((await first).status, 'PENDING');
  await wait(200);
  assert.equal(f.read('api.ts'), api);
  assert.equal((await retry(() => f.apply(edits))).ok, true);
  await f.close();
  assert.equal((await f.warm()).warm, false);
});

test('disabled checks, unchecked JS, no-check directives, and configuration edits never produce approval', async (t) => {
  const f = fixture(t);
  await f.warm();
  assert.equal((await retry(() => f.apply([change('// @ts-nocheck\n' + api)]))).code, 'UNCHECKED_SOURCE');
  assert.equal((await f.apply([change('{}', 'package.json', null)])).code, 'CONFIG_EDIT');
  assert.equal((await retry(() => f.apply([change('const x=1;', 'other.js', null)]))).code, 'UNCHECKED_JS');
  f.write('tsconfig.json', '{"compilerOptions":{"noCheck":true}}');
  assert.equal((await f.warm()).code, 'UNSUPPORTED_PROJECT');
  assert.equal(existsSync(join(f.root, 'other.js')), false);
});

test('worker crash and hang release waiters and replacement workers can start', async (t) => {
  const url = (code) => new URL('data:text/javascript,' + encodeURIComponent(code));
  for (const code of ['process.exit(2)', 'setInterval(()=>{},1000)']) {
    const f = fixture(t, { workerURL: url(code), recoveryMs: 200 });
    assert.equal((await f.warm()).code, 'LANGUAGE_UNAVAILABLE');
    assert.equal((await f.warm()).code, 'LANGUAGE_UNAVAILABLE');
    assert.equal(f.read('api.ts'), api);
  }
});

test('changing a dependency or cancelling during the last authority check prevents publication', async (t) => {
  const f = fixture(t);
  await f.warm();
  const edits = [change('export const n = 2;')];
  const ac = new AbortController();
  const cancelled = await retry(() =>
    f.apply(edits, {
      signal: ac.signal,
      checkAuthority() {
        ac.abort();
        return true;
      },
    }),
  );
  assert.equal(cancelled.code, 'CANCELLED');
  const race = await retry(() =>
    f.apply(edits, {
      checkAuthority() {
        f.write('client.ts', client.replace('number', '1'));
        return true;
      },
    }),
  );
  assert.equal(race.status, 'STALE');
  assert.equal(f.read('api.ts'), api);
});

test('a fixed error cannot cancel an identical new error in another function', async (t) => {
  const f = fixture(t);
  const before = 'function first(){const n:number="x";} function second(){const n:number=3;}';
  const after = 'function first(){const n:number=3;} function second(){const n:number="x";}';
  f.write('shift.ts', before);
  await f.warm();
  const r = await retry(() => f.check([change(after, 'shift.ts', before)]));
  assert.equal(r.count, 1);
  assert.equal(r.diagnostics[0].code, 2322);
});

test('dependency JSON, extended configs and required project inputs participate in validation', async (t) => {
  const f = fixture(t);
  const base =
    '{"compilerOptions":{"strict":true,"resolveJsonModule":true,"moduleResolution":"node","skipLibCheck":true}}';
  f.write('base.json', base);
  f.write('tsconfig.json', '{"extends":"./base.json","files":["api.ts","client.ts"]}');
  f.write('client.ts', "import data = require('./data.json');const v: number=data.value;");
  f.write('data.json', '{"value":1}');
  assert.equal((await f.warm()).baselineErrors, 0);
  const data = await retry(() => f.check([change('{"value":"x"}', 'data.json', '{"value":1}')]));
  assert.equal(data.diagnostics[0]?.code, 2322, JSON.stringify(data));
  assert.equal((await retry(() => f.check([change(null)]))).code, 'REQUIRED_FILE');
  await f.warm();
  assert.equal((await retry(() => f.check([change('{}', 'base.json', base)]))).code, 'CONFIG_EDIT');
  assert.equal((await f.apply([change(api, 'node_modules/test.ts', null)])).code, 'UNSAFE_PATH');
});

test('deleting the last configured root cannot pass by eliminating the entire program', async (t) => {
  const f = fixture(t);
  f.write('tsconfig.json', '{"include":["api.ts"],"compilerOptions":{"skipLibCheck":true}}');
  await f.warm();
  assert.equal((await retry(() => f.apply([change(null)]))).code, 'EMPTY_PROJECT');
  assert.equal(f.read('api.ts'), api);
});

test('incremental checking catches transitive importers and native readback only reuses exact edits', async (t) => {
  const f = fixture(t);
  f.write('client.ts', "export {n} from './api';");
  f.write('third.ts', "import {n} from './client'; const expected:number=n;");
  await f.warm();
  const bad = await retry(() => f.check([change(proposed)]));
  assert.deepEqual(
    bad.diagnostics.map((d) => [d.path, d.code]),
    [['third.ts', 2322]],
  );
  const next = 'export const n = 4;\n';
  assert.equal((await retry(() => f.check([change(next)]))).status, 'CHECKED');
  f.write('api.ts', next);
  const native = await retry(() => f.check([change(proposed, 'api.ts', next)]));
  assert.equal(native.warm, true);
  assert.equal(native.status, 'REJECTED');
  assert.equal(f.read('api.ts'), next);
});

test('a valid type change cannot bypass a sidecar, including if one appears at commit', async (t) => {
  const f = fixture(t);
  const before = 'export function double(x: number): number { return x * 2; }';
  const after = before.replace('x * 2', 'x + x');
  const contract = JSON.stringify({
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
  });
  f.write('double.ts', before);
  await f.warm();
  const edits = [change(after, 'double.ts', before)];
  const stale = await retry(() =>
    f.apply(edits, {
      checkAuthority() {
        f.write('double.islx.json', contract);
        return true;
      },
    }),
  );
  assert.equal(stale.status, 'STALE');
  assert.equal(f.read('double.ts'), before);
  await f.warm();
  const wrong = await retry(() => f.apply([change(before.replace('x * 2', 'x * 3'), 'double.ts', before)]));
  assert.equal(wrong.status, 'REJECTED', JSON.stringify(wrong));
  assert.equal(f.read('double.ts'), before);
  const right = await retry(() => f.apply(edits));
  assert.equal(right.status, 'APPLIED', JSON.stringify(right));
  assert.equal(right.evidence[0].tier, 'PROVEN_DUAL_SMT');
  assert.equal(right.functionalCorrectness, 'UNVERIFIED');
  assert.equal(f.read('double.ts'), after);
});

test('checked JS and inferred TypeScript projects reject new type errors without installing packages', async (t) => {
  const f = fixture(t, {}, null);
  f.write('plain.js', '/** @type {number} */ const j = 1;');
  await f.warm(['plain.js']);
  const r = await retry(() =>
    f.apply([change('/** @type {number} */ const j = "x";', 'plain.js', f.read('plain.js'))]),
  );
  assert.equal(r.diagnostics[0]?.code, 2322, JSON.stringify(r));
  assert.equal((await retry(() => f.check([change(proposed)]))).status, 'REJECTED');
  assert.equal(existsSync(join(f.root, 'node_modules')), false);
});

test('opening imports keeps the project warm and new roots get their own baseline', async (t) => {
  const f = fixture(t);
  f.write('tsconfig.json', '{"files":["client.ts"],"compilerOptions":{"skipLibCheck":true}}');
  const extra = "import {n} from './api'; const legacy: string = n; const one: 1 = n;";
  f.write('extra.ts', extra);
  assert.equal((await f.warm()).baselineErrors, 0);
  const imported = await f.warm(['api.ts']);
  assert.equal(imported.warm, true);
  assert.equal(imported.baselineErrors, 0);
  const edits = [change('export const n = 2;')];
  assert.equal((await retry(() => f.check(edits))).status, 'CHECKED');
  const added = await f.warm(['extra.ts']);
  assert.equal(added.warm, true);
  assert.equal(added.baselineErrors, 1);
  const next = await retry(() => f.check([...edits, change(extra + '\n', 'extra.ts', extra)]));
  assert.equal(next.status, 'REJECTED');
  assert.equal(next.diagnostics[0].path, 'extra.ts');
  assert.equal(next.count, 1);
  const configured = await retry(() => f.check(edits));
  assert.equal(configured.baselineErrors, 0);
  assert.equal(configured.status, 'CHECKED');
});

test('opening an excluded declaration cannot supply globals to later edits', async (t) => {
  const f = fixture(t);
  f.write('tsconfig.json', '{"files":["client.ts"],"compilerOptions":{"skipLibCheck":true}}');
  f.write('excluded.ts', 'declare const hidden: number;');
  const other = 'export const ok = 1;';
  f.write('other.ts', other);
  for (const edit of [change('export const n = hidden;'), change('export const ok = hidden;', 'other.ts', other)]) {
    assert.equal((await f.warm(['excluded.ts'])).status, 'READY');
    const result = await retry(() => f.check([edit]));
    assert.equal(result.status, 'REJECTED');
    assert.deepEqual(result.diagnostics.map((d) => [d.path, d.code]), [[edit.path, 2304]]);
  }
});

test('identical previews reuse only diagnostics, never mutable results, permission or a prior write', async (t) => {
  const f = fixture(t);
  await f.warm();
  const bad = [change(proposed)];
  const rejected = await retry(() => f.check(bad));
  const version = rejected.baseVersions['api.ts'];
  rejected.baseVersions['api.ts'] = 99999;
  rejected.diagnostics[0].code = 0;
  const repeated = await retry(() => f.check(bad));
  assert.equal(repeated.diagnosticReuse, 'repeat');
  assert.equal(repeated.workerMs, 0);
  assert.equal(repeated.baseVersions['api.ts'], version);
  assert.equal(repeated.diagnostics[0].code, 2322);
  const edits = [change('export const n = 2;')];
  const first = await retry(() => f.check(edits));
  assert.equal(first.status, 'CHECKED');
  assert.notEqual(first.diagnosticReuse, 'repeat');
  const denied = await retry(() => f.apply(edits, { checkAuthority: () => false }));
  assert.equal(denied.code, 'AUTHORITY_DENIED');
  assert.equal(f.read('api.ts'), api);
  assert.equal((await retry(() => f.check(edits))).status, 'CHECKED');
  const applied = await retry(() => f.apply(edits, { checkAuthority: () => true }));
  assert.equal(applied.status, 'APPLIED');
  assert.equal(applied.diagnosticReuse, 'repeat');
  assert.equal(applied.functionalCorrectness, 'UNVERIFIED');
  assert.equal(f.read('api.ts'), edits[0].after);
  assert.equal((await f.apply(edits)).status, 'STALE');
});

test('changed importers, new modules, configs and contracts veto repeated proposals', async (t) => {
  const f = fixture(t);
  const edits = [change('export const n = 2;')];
  await f.warm();
  assert.equal((await retry(() => f.check(edits))).status, 'CHECKED');
  f.write('client.ts', client.replace('number', '1'));
  assert.equal((await retry(() => f.apply(edits))).status, 'STALE');
  assert.equal((await retry(() => f.check(edits))).status, 'REJECTED');
  f.write('tsconfig.json', '{"compilerOptions":{"skipLibCheck":true}}');
  assert.equal((await retry(() => f.check(edits))).status, 'STALE');
  f.write('client.ts', client);
  await f.warm();
  assert.equal((await retry(() => f.check(edits))).status, 'CHECKED');
  f.write('new.ts', client.replace('number', '1'));
  assert.equal((await retry(() => f.apply(edits))).status, 'STALE');
  f.write('new.ts', '');
  f.write('tsconfig.json', '{"files":["client.ts"],"compilerOptions":{"skipLibCheck":true}}');
  await f.warm(['api.ts']);
  assert.equal((await retry(() => f.check(edits))).status, 'CHECKED');
  f.write('api.islx.json', '{}');
  const veto = await retry(() => f.apply(edits));
  assert.equal(veto.ok, false);
  assert.equal(veto.code, 'UNSUPPORTED_CONTRACT_SOURCE');
  assert.equal(f.read('api.ts'), api);
});

test('a newly probed missing import invalidates a repeated denial when it appears', async (t) => {
  const f = fixture(t);
  f.write('tsconfig.json', '{"files":["client.ts"],"compilerOptions":{"skipLibCheck":true}}');
  await f.warm();
  assert.equal((await retry(() => f.check([change(api + '// first')]))).status, 'CHECKED');
  const edits = [change("export {n} from './later';")];
  const missing = await retry(() => f.check(edits));
  assert.equal(missing.status, 'REJECTED');
  assert.equal(missing.diagnostics[0].code, 2307);
  f.write('later.ts', api);
  assert.equal((await retry(() => f.check(edits))).status, 'STALE');
  const restored = await retry(() => f.check(edits));
  assert.equal(restored.status, 'CHECKED');
  assert.notEqual(restored.diagnosticReuse, 'repeat');
  await f.close();
  await f.warm();
  assert.notEqual((await retry(() => f.check(edits))).diagnosticReuse, 'repeat');
});

test('virtual additions follow project include and exclude rules for ambient declarations', async (t) => {
  const f = fixture(t);
  f.write('tsconfig.json', '{"include":["*.ts","src/**/*.ts"],"compilerOptions":{"skipLibCheck":true}}');
  await f.warm();
  const batch = (path) => [change('export const n = hidden;'), change('declare const hidden: number;', path, null)];
  const outside = await retry(() => f.check(batch('private/globals.ts')));
  assert.equal(outside.status, 'REJECTED');
  assert.deepEqual(outside.diagnostics.map((d) => [d.path, d.code]), [['api.ts', 2304]]);
  const inside = await retry(() => f.check(batch('src/globals.ts')));
  assert.equal(inside.status, 'CHECKED', JSON.stringify(inside));
  assert.equal(existsSync(join(f.root, 'src')), false);
});

test('pending results require fresh dependencies and cannot publish after a deadline', async (t) => {
  const f = fixture(t);
  await f.warm();
  const edits = [change('export const n = 2;')];
  assert.equal((await f.apply(edits, { timeoutMs: 0 })).status, 'PENDING');
  f.write('client.ts', client.replace('number', '1'));
  const result = await retry(() => f.apply(edits));
  assert.equal(result.status, 'STALE');
  assert.equal(f.read('api.ts'), api);
  assert.equal((await retry(() => f.apply(edits))).status, 'REJECTED');
  assert.equal(f.read('api.ts'), api);
});

test('the first mixed batch in an empty project respects included files', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-empty-')));
  const service = createEditPrecheck();
  t.after(async () => {
    await service.closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(root, 'tsconfig.json'), '{"include":["src/**/*.ts"],"compilerOptions":{"skipLibCheck":true}}');
  assert.equal((await service.warmWorkspace(root)).status, 'READY');
  const edits = [change('export const n = hidden;', 'src/api.ts', null),
    change('declare const hidden: number;', 'private/globals.ts', null)];
  const result = await retry(() => service.precheckWorkspaceEdits({ workspaceRoot: root, edits }));
  assert.equal(result.status, 'REJECTED', JSON.stringify(result));
  assert.deepEqual(result.diagnostics.map((d) => [d.path, d.code]), [['src/api.ts', 2304]]);
  const extra = await retry(() => service.precheckWorkspaceEdits({ workspaceRoot: root, edits: [edits[1]] }));
  assert.equal(extra.status, 'CHECKED');
});

test('early diagnostics stay read-only across expiry, retry, authorization loss and publication', async t => {
  const f = fixture(t);
  const body = api + '// ' + 'padding'.repeat(10000) + '\nconst target: number = 1;\n';
  f.write('api.ts', body);
  assert.equal((await f.warm()).baselineErrors, 0);
  const proposal = text => [change(body.replace('target: number = 1;', 'target: number = ' + text + ';'), 'api.ts', body)];
  const invalid = proposal("'bad'");
  const late = await f.apply(invalid, { timeoutMs: 0 });
  assert.equal(late.status, 'PENDING');
  const denied = await retry(() => f.apply(invalid));
  assert.equal(denied.diagnosticScope, 'region');
  assert.equal(denied.status, 'REJECTED');
  const repeated = await retry(() => f.apply(invalid));
  assert.equal(repeated.diagnosticScope, 'region');
  assert.equal(repeated.diagnosticReuse, 'repeat');
  assert.equal((await retry(() => f.apply(invalid, { checkAuthority: () => false }))).code, 'AUTHORITY_DENIED');
  const syntax = await retry(() => f.apply(proposal('')));
  assert.equal(syntax.status, 'REJECTED');
  assert.equal(syntax.diagnosticScope, 'syntax');
  assert.equal(syntax.diagnostics[0].code, 1109);
  assert.equal(f.read('api.ts'), body);
  const batch = await retry(() => f.apply([...invalid, change(client + 'const other: number = false;', 'client.ts', client)]));
  assert.equal(batch.status, 'REJECTED');
  assert.equal(batch.diagnosticScope, undefined);
  assert.deepEqual(batch.diagnostics.map(d => d.path).sort(), ['api.ts', 'client.ts']);
  assert.equal(f.read('api.ts'), body);
  assert.equal(f.read('client.ts'), client);
  const good = proposal('2');
  const applied = await retry(() => f.apply(good));
  assert.equal(applied.status, 'APPLIED');
  assert.equal(applied.diagnosticScope, undefined);
  assert.equal(applied.functionalCorrectness, 'UNVERIFIED');
  assert.equal(f.read('api.ts'), good[0].after);
});

test('a partial reply with a success flag or no diagnostic cannot authorize a write or rejection', async t => {
  const workerURL = new URL('data:text/javascript,' + encodeURIComponent(`
    import { parentPort } from 'node:worker_threads';
    parentPort.on('message', ({ id, edits }) => {
      if (!edits?.length) return;
      const good = edits[0].after.includes('123');
      parentPort.postMessage({
        id, status: good ? 'CHECKED' : 'REJECTED', diagnosticScope: good ? 'region' : 'syntax',
        diagnostics: [], count: 0, view: { files: new Map(), directories: new Map() }
      });
    });
  `));
  const f = fixture(t, { workerURL });
  for (const value of ['123', '456']) {
    const result = await retry(() => f.apply([change(api.replace('1', value))]));
    assert.equal(result.status, 'UNVERIFIED');
    assert.equal(f.read('api.ts'), api);
  }
});

test('revisiting a completed alternative reuses only language checks and publishes against a fresh view', async t => {
  const f = fixture(t);
  f.write('old.ts', 'const old: number = "existing";');
  assert.equal((await f.warm()).baselineErrors, 1);
  const a = [change('export const n = 2;')];
  const b = [change('export const n = 3;')];
  const first = await retry(() => f.check(a));
  assert.equal(first.status, 'CHECKED');
  const second = await retry(() => f.check(b));
  assert.equal(second.status, 'CHECKED');
  assert.equal((await retry(() => f.check([change(proposed)]))).status, 'REJECTED');
  const again = await retry(() => f.check(a));
  assert.equal(again.diagnosticReuse, 'alternative');
  assert.equal(again.baselineErrors, 1);
  assert.ok(again.revision > second.revision);
  assert.ok(again.proposedVersions['api.ts'] > first.proposedVersions['api.ts']);
  assert.equal(again.functionalCorrectness, 'UNVERIFIED');
  assert.equal(f.read('api.ts'), api);
  const denied = await retry(() => f.apply(b, { checkAuthority: () => false }));
  assert.equal(denied.code, 'AUTHORITY_DENIED');
  assert.equal(f.read('api.ts'), api);
  const applied = await retry(() => f.apply(a));
  assert.equal(applied.status, 'APPLIED');
  assert.equal(applied.diagnosticReuse, 'alternative');
  assert.equal(f.read('api.ts'), a[0].after);
  assert.equal((await retry(() => f.apply(b))).status, 'STALE');
  const followUp = await retry(() => f.check([change(proposed, 'api.ts', a[0].after)]));
  assert.equal(followUp.warm, true);
  assert.equal(followUp.status, 'REJECTED');
  assert.deepEqual(followUp.diagnostics.map(d => [d.path, d.code]), [['client.ts', 2322]]);
});

test('alternatives bind the full ordered batch and leave sidecar and dependency checks live', async t => {
  const f = fixture(t, undefined, null);
  f.write('tsconfig.json', '{"files":["client.ts"],"compilerOptions":{"strict":true,"skipLibCheck":true}}');
  await f.warm();
  const batch = [change(proposed), change(client.replace('number', 'string'), 'client.ts', client)];
  const other = [change('export const n = 4;')];
  assert.equal((await retry(() => f.check(batch))).status, 'CHECKED');
  assert.equal((await retry(() => f.check([batch[0]]))).status, 'REJECTED');
  assert.notEqual((await retry(() => f.check([...batch].reverse()))).diagnosticReuse, 'alternative');
  assert.equal((await retry(() => f.check(batch))).diagnosticReuse, 'alternative');
  assert.equal((await retry(() => f.check(other))).status, 'CHECKED');
  f.write('api.islx.json', '{}');
  const veto = await retry(() => f.apply(batch));
  assert.equal(veto.code, 'UNSUPPORTED_CONTRACT_SOURCE');
  assert.equal(veto.diagnosticReuse, 'alternative');
  assert.equal(f.read('api.ts'), api);
  assert.equal(f.read('client.ts'), client);
  f.write('client.ts', client.replace('number', '1'));
  const stale = await retry(() => f.apply(other));
  assert.equal(stale.ok, false);
  assert.ok(['STALE', 'REJECTED'].includes(stale.status));
  assert.equal(f.read('api.ts'), api);
});

test('alternative diagnostics are bounded and never cross a changed project baseline', async t => {
  const f = fixture(t);
  await f.warm();
  const option = n => [change('export const n = ' + n + ';')];
  for (let i = 2; i <= 10; i++) assert.equal((await retry(() => f.check(option(i)))).status, 'CHECKED');
  assert.notEqual((await retry(() => f.check(option(2)))).diagnosticReuse, 'alternative');
  assert.equal((await retry(() => f.check(option(9)))).diagnosticReuse, 'alternative');

  // The same edit to api.ts becomes invalid after an independent, approved
  // edit to an importer. No bytes of api.ts changed during that publication.
  const narrower = [change(client.replace('number', '1'), 'client.ts', client)];
  assert.equal((await retry(() => f.apply(narrower))).status, 'APPLIED');
  const conflict = await retry(() => f.apply(option(9)));
  assert.equal(conflict.status, 'REJECTED');
  assert.notEqual(conflict.diagnosticReuse, 'alternative');
  assert.equal(conflict.diagnostics[0].path, 'client.ts');
  assert.equal(f.read('api.ts'), api);
});

test('initializer reuse checks authority, publishes exact bytes and retires the old baseline', async t => {
  const f = fixture(t);
  const base = api + '// ' + 'padding'.repeat(10000) + '\nexport function initial() { let items = 0; return items; }\n';
  f.write('api.ts', base);
  assert.equal((await f.warm(['api.ts'])).status, 'READY');
  const proposed = value => [change(base.replace('items = 0', 'items = ' + value), 'api.ts', base)];
  const denied = await retry(() => f.apply(proposed(8), { checkAuthority: () => false }));
  assert.equal(denied.code, 'AUTHORITY_DENIED');
  assert.equal(f.read('api.ts'), base);
  const fresh = proposed(42);
  const applied = await retry(() => f.apply(fresh));
  assert.equal(applied.status, 'APPLIED');
  assert.equal(applied.diagnosticReuse, 'initializer');
  assert.equal(applied.functionalCorrectness, 'UNVERIFIED');
  assert.equal(f.read('api.ts'), fresh[0].after);
  assert.equal((await f.apply(proposed(8))).status, 'STALE');
  const again = fresh[0].after + '\nconst uniqueCount: number = 3;\n';
  assert.equal((await retry(() => f.apply([change(again, 'api.ts', fresh[0].after)]))).status, 'APPLIED');
  const duplicate = await retry(() => f.apply([change(again + '\nconst uniqueCount: number = 4;\n', 'api.ts', again)]));
  assert.equal(duplicate.status, 'REJECTED');
  assert.ok(duplicate.diagnostics.some(d => d.code === 2451));
  assert.equal(f.read('api.ts'), again);
});

test('needsWarmup resolves symlinked workspace paths identically to warmWorkspace', async (t) => {
  const realDir = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-real-')));
  const linkBase = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-link-')));
  const linkDir = join(linkBase, 'alias');
  symlinkSync(realDir, linkDir);
  writeFileSync(join(realDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, skipLibCheck: true } }));
  writeFileSync(join(realDir, 'api.ts'), api);
  const service = createEditPrecheck();
  t.after(async () => {
    await service.closeWorkspace(realDir);
    rmSync(linkBase, { recursive: true, force: true });
    rmSync(realDir, { recursive: true, force: true });
  });
  assert.equal(service.needsWarmup(linkDir, ['api.ts']), true);
  assert.equal((await service.warmWorkspace(linkDir)).status, 'READY');
  assert.equal(service.needsWarmup(realDir, ['api.ts']), false);
  assert.equal(service.needsWarmup(linkDir, ['api.ts']), false);
});
