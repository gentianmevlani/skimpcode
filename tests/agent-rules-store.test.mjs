import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { defaultRules } from '../shared/agent-rules.mjs';
import { openRules } from '../shared/agent-rules-store.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'rules-'));
const fileIn = (dir) => join(dir, 'agent-rules.json');
const looser = { ...defaultRules(), rules: { ...defaultRules().rules, git_push: 'allow' } };
const until = async (done, ms = 6_000) => { for (const end = Date.now() + ms; Date.now() < end && !done();) await new Promise((r) => setTimeout(r, 50)); return done(); };

// Side by side: several of these wait for the once-a-second look at the file.
describe('the saved rules', { concurrency: true }, () => {
test('a missing file gives the defaults', () => {
  const store = openRules(folder());
  assert.deepEqual(store.get(), defaultRules());
  assert.equal(store.problem(), null);
  store.close();
});

test('saves and reads back, in a private file', () => {
  const dir = join(folder(), 'new');
  const a = openRules(dir);
  a.save(looser);
  assert.equal(a.get().rules.git_push, 'allow');
  a.close();
  const b = openRules(dir);
  assert.equal(b.get().rules.git_push, 'allow');
  b.close();
  assert.equal(statSync(fileIn(dir)).mode & 0o777, 0o600);
});

for (const [name, content] of [['empty', ''], ['cut-off', '{"version":1,"ru'], ['newer', '{"version":2}']]) {
  test(`an ${name} file asks about everything, says why, and is left alone`, () => {
    const dir = folder();
    writeFileSync(fileIn(dir), content);
    const store = openRules(dir);
    assert.equal(store.get().follow, false);
    assert.match(store.problem(), /could not be read/i);
    store.close();
    assert.equal(readFileSync(fileIn(dir), 'utf8'), content);
  });
}

test('saving after a problem clears it', () => {
  const dir = folder();
  writeFileSync(fileIn(dir), 'x');
  const store = openRules(dir);
  store.save(defaultRules());
  assert.equal(store.problem(), null);
  assert.equal(store.get().follow, true);
  store.close();
});

test('a change from outside is undone and reported once', async () => {
  const dir = folder();
  let reports = 0;
  const store = openRules(dir, () => { reports++; });
  store.save(defaultRules());
  const saved = readFileSync(fileIn(dir), 'utf8');
  writeFileSync(fileIn(dir), '{"version":1,"rules":{"force_push":"allow"}}');
  assert.ok(await until(() => reports > 0));
  assert.equal(readFileSync(fileIn(dir), 'utf8'), saved);
  assert.equal(store.get().rules.force_push, 'block');
  store.save(looser);
  await new Promise((r) => setTimeout(r, 2_500));
  assert.equal(reports, 1, 'saving from the app is not a change from outside');
  store.close();
});

test('a rules file that appears from outside is undone too', async () => {
  const dir = folder();
  let reports = 0;
  const store = openRules(dir, () => { reports++; });
  writeFileSync(fileIn(dir), '{"version":1,"rules":{"force_push":"allow"}}');
  assert.ok(await until(() => reports > 0));
  assert.equal(store.get().rules.force_push, 'block');
  assert.doesNotMatch(readFileSync(fileIn(dir), 'utf8'), /"force_push": "allow"/);
  store.close();
});

test('a save that fails throws and keeps the rules in force', () => {
  const dir = folder();
  const store = openRules(dir, () => {});
  chmodSync(dir, 0o500);
  try {
    assert.throws(() => store.save(looser));
    assert.equal(store.get().rules.git_push, 'ask');
  } finally { chmodSync(dir, 0o700); store.close(); }
  assert.equal(existsSync(fileIn(dir)), false);
});

test('without a guard the file is simply followed, so the terminal sees what the app saved', () => {
  const dir = folder();
  const terminal = openRules(dir);
  const app = openRules(dir, () => assert.fail('nothing came from outside'));
  app.save(looser);
  assert.equal(terminal.get().rules.git_push, 'allow');
  app.close();
  terminal.close();
});

test('two open apps settle on the stricter value instead of undoing each other forever', async () => {
  const dir = folder();
  let reports = 0;
  const a = openRules(dir, () => { reports++; });
  const b = openRules(dir, () => { reports++; });
  a.save({ ...defaultRules(), rules: { ...defaultRules().rules, git_push: 'allow', deploy: 'block' } });
  assert.ok(await until(() => a.get().rules.git_push === 'ask' && b.get().rules.deploy === 'block'));
  const settled = reports;
  await new Promise((r) => setTimeout(r, 4_500));
  assert.equal(reports, settled);
  assert.deepEqual(a.get(), b.get());
  a.close();
  b.close();
});
});
