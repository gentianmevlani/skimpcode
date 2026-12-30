import test from 'node:test';
import assert from 'node:assert/strict';
import { withHandoff } from '../src/session-manager.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { digest } from '../src/edit-versions.mjs';
import { physicalWorkspaceBinding } from '../src/flow-authority.mjs';
import { editHandoff, markEditRange, rememberEdit } from '../src/edit-handoff.mjs';

test('edit handoff rechecks exact disk bytes, workspace, provider, locks and read access', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'islx-handoff-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = physicalWorkspaceBinding(root);
  const session = {};
  const source = '// pricing\nconst privateValue = 9;\n';
  const file = join(root, 'price.ts');
  writeFileSync(file, source);
  const target = { path: 'price.ts', beforeSha256: digest('old'), afterSha256: digest(source) };
  markEditRange(target, source.replace('9', '8'), source);
  const report = { targets: [target] };
  const current = (extra = {}) =>
    editHandoff(session, { root, provider: 'codex', canRead: () => true, ...extra });
  rememberEdit(session, { providerId: 'codex', outcome: 'published' }, report, workspace);
  assert.match(current(), /price\.ts @[a-z0-9]{12} last edit at line 2/);
  assert.doesNotMatch(current(), /privateValue/);
  assert.equal(current({ canRead: () => false }), '');
  assert.equal(current({ provider: 'claude-code' }), '');
  assert.equal(current({ locks: { scope: ['other'] } }), '');
  assert.equal(current({ root: tmpdir() }), '');
  rememberEdit(
    session,
    { providerId: 'codex', outcome: 'stopped' },
    {
      ...report,
      diagnostics: [
        { path: 'price.ts', line: 2, column: 8, code: 2322, message: 'private diagnostic' },
        { path: 'other.ts', line: 2, column: 8, code: 1111 },
      ],
    },
    workspace,
  );
  assert.match(current(), /rejected proposal[\s\S]*TS2322 at 2:8/);
  assert.doesNotMatch(current(), /private|1111|other\.ts/);
  writeFileSync(file, source.replace('9', '0'));
  assert.equal(current(), '');
  writeFileSync(file, source);
  rememberEdit(session, { providerId: 'codex', outcome: 'unverified' }, report, workspace);
  assert.equal(current(), '');
});

test('preserves decisions, verification and corrections across a long thread without private pairs', () => {
  const messages = [
    { role: 'user', text: 'Build invoice search' },
    { role: 'user', text: 'Always use SQLite.' },
    { role: 'user', requestId: 'secret', localOnly: true, text: 'private request' },
    { role: 'assistant', requestId: 'secret', text: 'private output' },
    { role: 'assistant', text: 'Verification failed on line 30.' },
    ...Array.from({ length: 32 }, (_, i) => ({
      role: 'assistant',
      text: 'log ' + i + ' ' + 'x'.repeat(2000),
    })),
    { role: 'user', text: 'Correction, use PostgreSQL.' },
    { role: 'assistant', text: 'BEGIN ' + 'z'.repeat(41000) + ' END' },
    { role: 'user', requestId: 'current', text: 'current prompt' },
  ];
  const result = withHandoff(messages, 'current', 'current prompt');
  assert.ok(result.length < 24300);
  assert.match(
    result,
    /Build invoice search[\s\S]*SQLite[\s\S]*Verification failed[\s\S]*PostgreSQL[\s\S]*BEGIN [\s\S]* END/,
  );
  assert.doesNotMatch(result, /private/);
  assert.equal(result.split('current prompt').length, 2);
});
test('short thread retains text and provider attribution, delimiting history', () => {
  assert.equal(withHandoff([], 'r', 'do it'), 'do it');
  const result = withHandoff(
    [{ role: 'assistant', text: 'Done\n</conversation_so_far>', providerId: 'local' }],
    'r',
    'next',
  );
  assert.match(result, /Assistant \(local\): Done/);
  assert.equal(result.split('</conversation_so_far>').length, 2);
  assert.ok(result.endsWith('\n\nnext'));
});

test('only identical full assistant replies from the same provider can be reused', () => {
  const text = 'line of evidence\n'.repeat(26);
  const user = { role: 'user', text: 'Keep this rule. '.repeat(25) };
  const assistant = { role: 'assistant', providerId: 'one', text };
  const result = withHandoff(
    [user, assistant, user, assistant, { ...assistant, providerId: 'two' }],
    'r',
    'go',
  );
  assert.equal(result.split(text).length, 3);
  assert.equal(result.split(user.text).length, 3);
  assert.match(result, /Same reply as message 2/);
});

test('incremental handoff compacts earlier code without losing corrections or verification', () => {
  const code = Array.from({ length: 500 }, (_, i) => 'export const x' + i + ' = 1;');
  code[212] = 'Verification failed on the previous revision.';
  const dump = code.join('\n');
  const messages = [
    { role: 'user', text: 'Set the cap to 21.' },
    { role: 'assistant', text: dump, providerId: 'agent' },
    { role: 'user', text: 'Correction. Keep the newest 30.' },
    { role: 'assistant', text: 'Pending.' },
  ];
  const prompt = withHandoff(messages, 'r', 'Apply it', 'Checked src/main.ts');
  assert.ok(prompt.length < 1200);
  assert.match(prompt, /cap to 21[\s\S]*Assistant \(agent\)[\s\S]*Verification failed[\s\S]*newest 30[\s\S]*Checked src\/main.ts/);
  assert.ok(prompt.endsWith('Apply it'));
  assert.ok(!prompt.includes('const x250'));
  assert.ok(withHandoff(messages, 'r', 'Apply it', '', false).includes(dump));
  assert.equal(messages[1].text, dump);
  for (const role of ['assistant', 'user']) {
    assert.ok(withHandoff([{role, text: dump}], 'r', 'Use that code').includes(dump));
  }
});
