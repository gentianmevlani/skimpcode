// The terminal follows the same rules as the app: ~/.skimpcode/agent-rules.json, asked before every step.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-term-')));
process.env.HOME = home; // before the terminal's code reads it: never this Mac's own rules
const repo = join(home, 'shop');
mkdirSync(repo);
execFileSync('git', ['init', '-q'], { cwd: repo });
const { buildCliTurn, runStreamingTurn, stepQuestion } = await import('../bin/tui/engine.mjs');
after(() => rmSync(home, { recursive: true, force: true }));

const seatbelt = { available: true, backend: 'seatbelt', binary: '/usr/bin/sandbox-exec' };
const bubblewrap = { available: false, backend: 'none', binary: null, reason: 'missing' };
const base = { bin: '/bin/agent', cwd: repo, model: '', allowNetwork: false, strictSandbox: false, prompt: 'hi', rules: { command: 'ask-us', lockedPaths: ['/rules/file'] } };
const settingsOf = (args) => JSON.parse(args[args.indexOf('--settings') + 1]);
const hookOf = (args) => settingsOf(args).hooks.PreToolUse[0].hooks[0].command;

test('a Claude Code turn and a Codex turn carry the check', () => {
  const boxed = buildCliTurn({ ...base, provider: 'claude', sandbox: 'workspace-write', osSandbox: seatbelt });
  assert.equal(hookOf(boxed.args), 'ask-us');
  assert.equal(settingsOf(boxed.args).sandbox.enabled, true);
  assert.deepEqual(settingsOf(boxed.args).sandbox.filesystem.denyWrite, ['/rules/file']);
  for (const [sandbox, osSandbox] of [['read-only', seatbelt], ['off', seatbelt], ['workspace-write', bubblewrap]]) {
    const { args } = buildCliTurn({ ...base, provider: 'claude', sandbox, osSandbox });
    assert.equal(hookOf(args), 'ask-us', sandbox);
    assert.equal(settingsOf(args).permissions, undefined, 'only the sandbox may approve commands by itself');
  }

  const codex = join(home, 'codex');
  writeFileSync(codex, "#!/bin/sh\necho '--dangerously-bypass-hook-trust'\n", { mode: 0o755 });
  const { args } = buildCliTurn({ ...base, provider: 'codex', bin: codex, model: 'gpt-x', sandbox: 'workspace-write', resumeId: 'thr_1' });
  assert.deepEqual(args.slice(0, 5), ['exec', '-s', 'workspace-write', 'resume', 'thr_1']);
  for (const part of ['--ignore-user-config', '--dangerously-bypass-hook-trust', 'gpt-x']) assert.ok(args.includes(part), part);
  assert.match(args.join(' '), /hooks\.PreToolUse=.*ask-us/);
  assert.equal(args.at(-1), '-');
});

test('Antigravity cannot write the rules from inside its sandbox', () => {
  const { args } = buildCliTurn({ ...base, provider: 'agy', sandbox: 'workspace-write', osSandbox: seatbelt });
  assert.ok(args.join('\n').includes('(deny file-write* (literal "/rules/file")'));
});

/** A stand-in Claude Code that asks our check about `calls` and keeps the replies. */
const seen = join(home, 'seen.json');
function standIn(calls) {
  const bin = join(home, 'claude');
  writeFileSync(bin, `#!${process.execPath}
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
const command = JSON.parse(args[args.indexOf('--settings') + 1]).hooks.PreToolUse[0].hooks[0].command;
const replies = ${JSON.stringify(calls)}.map(([tool_name, tool_input]) =>
  JSON.parse(execFileSync('/bin/sh', ['-c', command], { input: JSON.stringify({ tool_name, tool_input, cwd: process.cwd() }) })).hookSpecificOutput ?? {});
require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(replies));
console.log(JSON.stringify({ type: 'result', result: 'Done.' }));
`, { mode: 0o755 });
  process.env.ISLX_CLAUDE_BIN = bin;
}
const push = ['Bash', { command: 'git push' }];
const turn = async (options = {}) => {
  const res = await runStreamingTurn({ cwd: repo, prompt: 'hi', provider: 'claude', model: '', agentModeId: 'build', sandboxMode: 'off', allowNetwork: false, ...options });
  assert.equal(res.error, '');
  return JSON.parse(readFileSync(seen, 'utf8'));
};
beforeEach(() => rmSync(join(home, '.skimpcode'), { recursive: true, force: true }));

test('with nobody to ask, Ask is a no with a reason, and nothing is approved outside a sandbox', async () => {
  standIn([push, ['Bash', { command: 'ls' }], ['WebFetch', { url: 'https://example.com' }]]);
  const [pushed, listed, fetched] = await turn();
  assert.equal(pushed.permissionDecision, 'deny');
  assert.match(pushed.permissionDecisionReason, /nobody is there/i);
  assert.equal(listed.permissionDecision, undefined);
  assert.equal(fetched.permissionDecision, 'deny');
  // --network is the user's yes to the internet, and to nothing else.
  const online = await turn({ allowNetwork: true });
  assert.equal(online[0].permissionDecision, 'deny');
  assert.notEqual(online[2].permissionDecision, 'deny');
  assert.deepEqual(readdirSync(join(home, '.skimpcode/run')), [], 'nothing is left behind');
});

test('someone at the terminal is asked, and their answer decides', async () => {
  standIn([push]);
  const asked = [];
  const answer = (value) => async (question) => { asked.push(stepQuestion(question)); return value; };
  assert.equal((await turn({ onAsk: answer('allow') }))[0].permissionDecision, 'allow');
  const [refused] = await turn({ onAsk: answer('deny') });
  assert.equal(refused.permissionDecision, 'deny');
  assert.match(refused.permissionDecisionReason, /user said no/i);
  assert.deepEqual(asked[0], { ...asked[0], title: 'Claude Code wants to: Push commits to remote branches', detail: 'git push' });
});

test('the rules set in the app decide here too', async () => {
  mkdirSync(join(home, '.skimpcode'));
  writeFileSync(join(home, '.skimpcode/agent-rules.json'), JSON.stringify({ version: 1, follow: true, rules: { git_push: 'block', run_command: 'block' }, exceptions: {}, protected: [] }));
  standIn([push, ['Bash', { command: 'npm test' }]]);
  const replies = await turn({ onAsk: async () => assert.fail('a blocked step is never asked about') });
  assert.deepEqual(replies.map((r) => r.permissionDecision), ['deny', 'deny']);
});

test('a question cannot hide what it is about', () => {
  const question = (input, extra = {}) => stepQuestion({ run: { agent: 'codex' }, tool: 'Bash', input, decision: { label: 'Deploy to an environment', ...extra } });
  assert.equal(question({ command: 'vercel deploy\u001b[2K\r ls' }).detail, 'vercel deploy ls');
  assert.equal(question({ command: 'ls \u202e#hsup tig' }).detail, 'ls \ufffd#hsup tig');
  assert.equal(question({ url: 'https://x.dev', prompt: 'read' }).detail, 'https://x.dev');
});
