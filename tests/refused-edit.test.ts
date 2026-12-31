import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

import { createDesktopProviderRouter, islxToolsServer } from '../electron/workspace-host-ipc';

let tmp = '';
beforeEach(() => { tmp = realpathSync(mkdtempSync(join(tmpdir(), 'refused-edit-'))); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(tmp, { recursive: true, force: true }); });

// A stand-in Claude Code: asks the real check before each write, as the CLI does, writes what it may, then answers.
it.skipIf(process.platform === 'win32')('a file outside the folder is left alone and the agent still finishes with its answer', async () => {
  const root = join(tmp, 'open'), outside = join(tmp, 'elsewhere'), bin = join(tmp, 'claude');
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(bin, `#!${process.execPath}
const { execFileSync } = require('node:child_process'), fs = require('node:fs');
const args = process.argv.slice(2);
const say = (o) => console.log(JSON.stringify({ session_id: 's1', ...o }));
process.stdin.once('data', () => {
  const hooks = JSON.parse(args[args.indexOf('--settings') + 1]).hooks.PreToolUse;
  const command = hooks.find((h) => h.matcher.includes('Edit')).hooks[0].command;
  [${JSON.stringify(join(outside, 'plan.md'))}, ${JSON.stringify(join(root, 'notes.md'))}].forEach((file_path, i) => {
    const input = { file_path, content: 'done' };
    say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't' + i, name: 'Write', input }] } });
    const out = JSON.parse(execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8',
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: input, cwd: process.cwd() }) }));
    const no = out.hookSpecificOutput?.permissionDecision === 'deny';
    if (!no) fs.writeFileSync(file_path, 'done');
    say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' + i, is_error: no, content: no ? out.hookSpecificOutput.permissionDecisionReason : 'ok' }] } });
  });
  say({ type: 'result', subtype: 'success', result: 'Here is what I did.' });
});
`, { mode: 0o755 });
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(tmp, 'accounts.json'));
  vi.stubEnv('ISLX_CLAUDE_BIN', bin);
  const engine = fileURLToPath(new URL('../', import.meta.url));
  const router = createDesktopProviderRouter({
    stateDir: tmp, getActiveRepoRoot: () => root, islxTools: (cwd) => islxToolsServer(engine, cwd, tmp),
  });
  const out = await router['claude-code']!({
    prompt: 'Tick the plan', session: { providerId: 'claude-code', modelId: 'default', checkoutPath: root, conversationId: 'one' },
  });
  expect(out.text).toContain('Here is what I did.');
  expect(existsSync(join(outside, 'plan.md'))).toBe(false);
  expect(readFileSync(join(root, 'notes.md'), 'utf8')).toBe('done');
  expect(out.editVerification).toMatchObject({ ok: true, paths: ['notes.md'] });
}, 20_000);
