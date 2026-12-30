// A chat's Claude Code and Codex ask the user's rules before every step (shared/agent-rules-gate.mjs).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setPlanMode } from '../electron/plan-mode.js';
import { createDesktopProviderRouter, islxToolsServer, type DesktopProviderTurnInput } from '../electron/workspace-host-ipc.js';
import { defaultRules } from '../shared/agent-rules.mjs';
import { createRulesGate, type GateAnswer, type GateQuestion, type RulesGate } from '../shared/agent-rules-gate.mjs';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

const ENGINE = join(import.meta.dirname, '..');
let dir: string;
let root: string;
let gate: RulesGate;
let asked: GateQuestion[];
let answer: (q: GateQuestion) => Promise<GateAnswer>;

/** Both stand-ins take the turn's message as a list of steps, ask our check about each, and do the ones it lets through. */
const STAND_IN = `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
if (args.includes('--help')) { console.log('--dangerously-bypass-hook-trust'); process.exit(0); }
fs.appendFileSync(LOG, JSON.stringify({ args, pid: process.pid }) + '\\n');
const ask = (command, body) => new Promise((done) => {
  const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', () => done(JSON.parse(out).hookSpecificOutput ?? {}));
  child.stdin.end(JSON.stringify(body));
});
async function work(hooks, steps, edited) {
  const replies = [];
  for (const { tool, input, write } of steps) {
    // Every hook that matches runs, side by side, and one no is enough: that is how both agents do it.
    const all = await Promise.all(hooks.filter((h) => new RegExp(h.matcher === '*' ? '.*' : h.matcher).test(tool))
      .map((h) => ask(h.command, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: process.cwd() })));
    const no = all.find((r) => r.permissionDecision === 'deny');
    replies.push(no ?? all.find((r) => r.permissionDecision) ?? {});
    if (write && !no) { fs.writeFileSync(write[0], write[1]); edited(write[0]); }
  }
  return JSON.stringify(replies);
}
`;
const CLAUDE = `
const settings = JSON.parse(args[args.indexOf('--settings') + 1] || '{}');
const hooks = (settings.hooks?.PreToolUse ?? []).map((h) => ({ matcher: h.matcher, command: h.hooks[0].command }));
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 's-1', ...o }) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', async (line) => {
  const text = JSON.parse(line).message.content;
  const steps = JSON.parse(text.slice(text.lastIndexOf('STEPS') + 5));
  const result = await work(hooks, steps, (path) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: path, name: 'Write', input: { file_path: path } }] } }));
  out({ type: 'result', result, usage: { input_tokens: 1, output_tokens: 1 } });
});
`;
const CODEX = `
const config = args.find((a) => a.startsWith('hooks.PreToolUse=')) ?? '';
const hooks = [...config.matchAll(/matcher=("(?:[^"\\\\]|\\\\.)*"),hooks=\\[\\{type="command",command=("(?:[^"\\\\]|\\\\.)*")/g)].map(([, m, c]) => ({ matcher: JSON.parse(m), command: JSON.parse(c) }));
const text = args.at(-1);
const out = (o) => console.log(JSON.stringify(o));
work(hooks, JSON.parse(text.slice(text.lastIndexOf('STEPS') + 5)), (path) => out({ type: 'item.completed', item: { id: path, type: 'file_change', status: 'completed', changes: [{ path }] } }))
  .then((said) => { out({ type: 'item.completed', item: { type: 'agent_message', text: said } }); out({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }); });
`;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'rules-chat-')));
  root = join(dir, 'shop');
  mkdirSync(join(root, 'pay'), { recursive: true });
  const files = {
    'api.ts': 'export const value = 1;\n', 'use.ts': 'import { value } from "./api";\nexport const count: number = value;\n',
    'pay/a.ts': 'export const pay = 1;\n', 'tsconfig.json': '{"compilerOptions":{"strict":true,"types":[],"skipLibCheck":true}}',
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  for (const [name, body] of [['claude', CLAUDE], ['codex', CODEX]] as const) {
    writeFileSync(join(dir, name), `#!${process.execPath}\nconst LOG = ${JSON.stringify(join(dir, 'starts'))};${STAND_IN}${body}`, { mode: 0o755 });
    vi.stubEnv(name === 'claude' ? 'ISLX_CLAUDE_BIN' : 'ISLX_CODEX_BIN', join(dir, name));
  }
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'no-accounts'));
  vi.stubEnv('CODEX_HOME', join(dir, 'codex-home'));
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  asked = [];
  answer = async () => 'deny';
  gate = createRulesGate({
    rules: () => ({ ...defaultRules(), protected: ['pay/**'] }),
    ask: (q) => { asked.push(q); return answer(q); },
    dir: join(dir, 'rules/run'),
  });
});
afterEach(() => { gate.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

type Step = { tool: string; input: object; write?: [path: string, text: string] };
type Agent = 'claude-code' | 'codex';
const starts = () => readFileSync(join(dir, 'starts'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; pid: number });
function chat(agent: Agent, { edits = false, id = `chat-${agent}`, title = 'Fix login', onTurnEnded = undefined as ((id: string, root: string) => void) | undefined } = {}) {
  const router = createDesktopProviderRouter({
    getActiveRepoRoot: () => root, stateDir: join(dir, 'state'), agentRules: { gate, unhinged: () => false }, onTurnEnded,
    ...(edits ? { islxTools: (cwd: string) => islxToolsServer(ENGINE, cwd, join(dir, 'mcp')) } : {}),
  }) as unknown as Record<string, (t: DesktopProviderTurnInput) => Promise<{ text: string; providerSessionId?: string }>>;
  let thread: string | undefined;
  return async (steps: Step[], signal?: AbortSignal) => {
    const out = await router[agent]!({
      prompt: `STEPS${JSON.stringify(steps)}`, signal,
      session: { conversationId: id, title, checkoutPath: root, providerId: agent, modelId: agent === 'codex' ? 'gpt-5.4' : 'claude-opus-5-6', providerSessionId: agent === 'codex' ? null : thread },
    });
    thread = out.providerSessionId;
    return JSON.parse(out.text) as { permissionDecision?: string; permissionDecisionReason?: string }[];
  };
}
const push: Step = { tool: 'Bash', input: { command: 'git push' } };
const list: Step = { tool: 'Bash', input: { command: 'ls' } };
const edit = (agent: Agent, path: string, from: string, to: string): Step => ({
  tool: agent === 'codex' ? 'apply_patch' : 'Edit',
  input: agent === 'codex' ? { command: `*** Begin Patch\n*** Update File: ${path}\n@@\n-${from}\n+${to}\n*** End Patch` } : { file_path: join(root, path), old_string: from, new_string: to },
  write: [join(root, path), `${to}\n`],
});

it.each(['claude-code', 'codex'] as const)('%s asks before a push, under its own chat, and gets on with the rest', async (agent) => {
  const [pushed, listed] = await chat(agent, { title: 'Fix login' })([push, list]);
  expect(pushed).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('said no') });
  expect(listed!.permissionDecision).toBe(agent === 'codex' ? undefined : 'allow');
  await chat(agent, { id: 'another', title: 'Ship it' })([push]);
  expect(asked.map((q) => [q.run.agent, q.run.title, q.run.root])).toEqual([[agent === 'codex' ? 'codex' : 'claude', 'Fix login', root], [agent === 'codex' ? 'codex' : 'claude', 'Ship it', root]]);
  if (agent === 'codex') expect(starts()[0]!.args).toEqual(expect.arrayContaining(['--ignore-user-config', '--dangerously-bypass-hook-trust']));
});

it('Claude Code stays running between turns and is still checked', async () => {
  const send = chat('claude-code');
  await send([list]);
  answer = async () => 'allow';
  expect((await send([push]))[0]!.permissionDecision).toBe('allow');
  expect(asked).toHaveLength(1);
  expect(starts()).toHaveLength(1);
});

it('a plan-mode turn never gets an automatic yes', async () => {
  setPlanMode('planned', true);
  try {
    const [listed, pushed] = await chat('claude-code', { id: 'planned' })([list, push]);
    expect([listed!.permissionDecision, pushed!.permissionDecision]).toEqual([undefined, 'deny']);
  } finally { setPlanMode('planned', false); }
});

it('a plan-mode turn changes no files, and does not fail over it', async () => {
  setPlanMode('planned', true);
  try {
    const [edited] = await chat('claude-code', { id: 'planned', edits: true })([edit('claude-code', 'api.ts', 'export const value = 1;', 'export const value = 2;')]);
    expect(edited).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('planning') });
    expect(asked).toHaveLength(0);
  } finally { setPlanMode('planned', false); }
});

it.each(['claude-code', 'codex'] as const)('a no to one file does not spoil the rest of a %s turn, and the edit check still runs', async (agent) => {
  const checks = await import('../packages/workspace-host/src/edit-precheck.mjs');
  expect((await checks.warmWorkspace(root, ['api.ts'])).status).toBe('READY');
  try {
    const [locked, broken, good] = await chat(agent, { edits: true })([
      edit(agent, 'pay/a.ts', 'export const pay = 1;', 'export const pay = 2;'),
      edit(agent, 'api.ts', 'export const value = 1;', 'export const value = "one";'),
      edit(agent, 'api.ts', 'export const value = 1;', 'export const value = 2;'),
    ]);
    expect(locked!.permissionDecisionReason).toContain('said no');
    expect(broken!.permissionDecisionReason).toMatch(/use\.ts\(2,\d+\): TS2322/);
    expect(good!.permissionDecision).not.toBe('deny');
    expect(readFileSync(join(root, 'pay/a.ts'), 'utf8')).toBe('export const pay = 1;\n');
    expect(readFileSync(join(root, 'api.ts'), 'utf8')).toBe('export const value = 2;\n');
  } finally { await checks.closeWorkspace(root); }
}, 20_000);

it.each(['claude-code', 'codex'] as const)('stopping a %s turn takes its question away', async (agent) => {
  const stop = new AbortController();
  let gone = false;
  answer = (q) => new Promise((done) => { q.signal.addEventListener('abort', () => { gone = true; done('deny'); }); setTimeout(() => stop.abort(), 50); });
  await expect(chat(agent)([push], stop.signal)).rejects.toThrow();
  await vi.waitFor(() => expect(gone).toBe(true), { timeout: 8_000 });
}, 15_000);

it.each(['claude-code', 'codex'] as const)('says when a turn of %s is over, also one that failed', async (agent) => {
  const ended = vi.fn();
  const send = chat(agent, { onTurnEnded: ended });
  await send([list]);
  expect(ended.mock.calls).toEqual([[`chat-${agent}`, root]]);
  await expect(send([list], AbortSignal.timeout(1))).rejects.toThrow();
  vi.stubEnv(agent === 'codex' ? 'ISLX_CODEX_BIN' : 'ISLX_CLAUDE_BIN', '/usr/bin/false');
  await chat(agent, { id: 'fails', onTurnEnded: ended })([list]).catch(() => undefined);
  expect(ended).toHaveBeenLastCalledWith('fails', root);
});
