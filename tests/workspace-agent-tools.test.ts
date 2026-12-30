import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Hosted turns route open-weight models through Codex when it is installed. Use only a Codex a test names,
// never the one on this Mac, so hosted tests stay on their stubbed fetch.
vi.mock('../electron/agent-accounts', async (original) => {
  const mod = await original<typeof import('../electron/agent-accounts')>();
  return { ...mod, binaries: { ...mod.binaries, codex: () => process.env.ISLX_CODEX_BIN || null } };
});

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

const ENGINE_ROOT = resolve(__dirname, '..');
const dirs: string[] = [];
const temp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A key saved the way Settings saves a throwaway one. */
function saveKey(stateDir: string, file: string) {
  mkdirSync(join(stateDir, 'smart-router'), { recursive: true });
  writeFileSync(join(stateDir, 'smart-router', file), `disposable:${Buffer.from('test-key').toString('base64')}`);
}

/** A chat-completions stream of the given chunks, as Cerebras and OpenRouter send it. */
function sse(chunks: object[]): Response {
  return new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`);
}

/** A model that calls islx_resolve whenever it is offered tools, and answers once it isn't. */
function toolHungryModel(requests: Record<string, any>[]) {
  return vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    if (!body.tools) return sse([{ choices: [{ delta: { content: 'Nothing verified fits; here is a hand-written parser.' } }] }, { usage: { total_tokens: 50 } }]);
    // The call arrives in pieces, as streamed tool calls do.
    return sse([
      { choices: [{ delta: { content: 'Checking SkimpCode.' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${requests.length}`, function: { name: 'islx_resolve', arguments: '{"intent":"parse a ' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'semver string"}' } }] } }] },
      { usage: { total_tokens: 100 } },
    ]);
  });
}

describe('SkimpCode tools in hosted-API agent turns', () => {

  it('leaves hosted turns as plain chat where the install has no SkimpCode tools', async () => {
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
    const requests: Record<string, any>[] = [];
    vi.stubGlobal('fetch', toolHungryModel(requests));
    const dir = temp('islx-ws-');
    saveKey(dir, 'openrouter.key');
    const { createDesktopProviderRouter, WIDGET_PROTOCOL } = await import('../electron/workspace-host-ipc');
    const out = await createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir }).openrouter({ prompt: 'hi' });
    expect(requests).toHaveLength(1);
    expect(requests[0].tools).toBeUndefined();
    expect(requests[0].messages[0].content).toBe(WIDGET_PROTOCOL);
    // Every question comes with two answers, the recommended one first.
    expect(WIDGET_PROTOCOL).toMatch(/exactly two different options/);
    expect(WIDGET_PROTOCOL).toMatch(/lead with the one you recommend[^.]*pick:true/i);
    expect(out.text).toBe('Nothing verified fits; here is a hand-written parser.');
  });
});

describe('hosted stream integrity', () => {
  const text = { choices: [{ delta: { content: 'Partial' } }] };
  const meter = { usage: { total_tokens: 24, prompt_tokens: 20, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 5 }, cost: 0.25 } };
  const first = { index: 0, id: 'first', function: { name: 'islx_resolve', arguments: '{"intent":"parse semver"}' } };
  const toolRound = (...calls: object[]) => ({ choices: [{ delta: { tool_calls: calls }, finish_reason: 'tool_calls' }] });
  const partial = `data: ${JSON.stringify(text)}\n\n`;

  async function fixture(responses: Response[], tools = false) {
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
      const response = responses.shift();
      if (!response) throw new Error('Unexpected extra request');
      return response;
    });
    vi.stubGlobal('fetch', fetch);
    const dir = temp('islx-hosted-');
    vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'no-accounts.json'));
    saveKey(dir, 'openrouter.key');
    const { createDesktopProviderRouter, islxToolsServer } = await import('../electron/workspace-host-ipc');
    const router = createDesktopProviderRouter({
      getActiveRepoRoot: () => dir, stateDir: dir,
      islxTools: tools ? root => islxToolsServer(ENGINE_ROOT, root, join(dir, 'agent-tools')) : undefined,
    });
    const onTool = vi.fn();
    const onUsage = vi.fn();
    return { dir, fetch, onTool, onUsage, run: (prompt = 'hi', skimmer = tools) => router.openrouter({ prompt, ...(skimmer ? { skimmer: true } : {}), onTool, onUsage }) };
  }

  const graph = { capabilityId: 'vibecheck.code_graph', inputs: { repoRoot: '.' } };



  it('bounds a stalled response, cancels its reader and disallows redirects', async () => {
    const cancel = vi.fn();
    const { run, fetch } = await fixture([new Response(new ReadableStream({ cancel }))]);
    vi.useFakeTimers();
    const checked = expect(run()).rejects.toMatchObject({ message: expect.stringContaining('timed out'), usage: null });
    await vi.advanceTimersByTimeAsync(180_001);
    await checked;
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ redirect: 'error' }));
  });

  it.each([
    ['stream error', () => sse([text, { error: { message: 'rejected' } }])],
    ['choice error', () => sse([text, { choices: [{ error: { message: 'rejected' } }] }])],
    ['truncated reply', () => new Response(partial)],
    ['broken JSON', () => new Response(partial + 'data: {bad\n\ndata: [DONE]\n\n')],
    ['invalid delta', () => sse([text, { choices: [{ delta: { content: {} } }] }])],
    ['length limit', () => sse([text, { choices: [{ finish_reason: 'length' }] }])],
    ['blocked content', () => sse([text, { choices: [{ finish_reason: 'content_filter' }] }])],
    ['incomplete tool request', () => sse([text, toolRound()])],
    ['unoffered tools', () => sse([text, toolRound(first)])],
    ['blank reply', () => sse([{ choices: [{ delta: { content: '  ' } }] }])],
  ] as const)('rejects %s before reporting success', async (_name, reply) => {
    const { run } = await fixture([reply()]);
    await expect(run()).rejects.toThrow(/openrouter/i);
  });

  it.each([
    { id: 'second', function: { name: 'unknown', arguments: '{}' } },
    { id: 'second', function: { name: 'islx_resolve', arguments: '{' } },
    { id: 'second', function: { name: 'islx_resolve', arguments: '[]' } },
    { id: 'second', function: { name: 'islx_resolve', arguments: '{"scope":"invented"}' } },
    { id: 'second', function: { name: 'islx_resolve', arguments: '{"intent":true}' } },
    { id: 'first', function: first.function },
    { id: '', function: first.function },
  ])('validates the entire tool batch before dispatch %#', async bad => {
    const { run, onTool, fetch } = await fixture([sse([toolRound(first, { index: 1, ...bad })])], true);
    await expect(run()).rejects.toThrow(/tool/i);
    expect(onTool).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('counts repeated usage snapshots once and accepts a final marker at EOF', async () => {
    const response = new Response(`: keepalive\r\n\r\n${partial}data: ${JSON.stringify(meter)}\n\ndata: ${JSON.stringify(meter)}\n\ndata: [DONE]`);
    const { run } = await fixture([response]);
    await expect(run()).resolves.toMatchObject({
      text: 'Partial', tokensUsed: 24, cachedTokens: 5, usage: { calls: 1, input: 15, cacheRead: 5, output: 4, costUsd: 0.25 },
    });
  });





});

describe('Antigravity CLI (agy) turns', () => {
  it('streams text deltas, tool updates, conversation resume and incremental usage from agy', async () => {
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
    const dir = temp('islx-ws-');
    const state = temp('islx-state-');
    const seenArgs = join(dir, 'agy-args.jsonl');
    const bin = join(dir, 'fake-agy');
    writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(seenArgs)}, JSON.stringify(argv) + '\\n');
const resumed = argv.includes('--conversation');
const cid = resumed ? argv[argv.indexOf('--conversation') + 1] : 'agy-conv-1';
console.log(JSON.stringify({ event: 'init', conversation_id: cid, init: { cwd: process.cwd(), permission_mode: 'accept-edits' } }));
if (!resumed) {
  console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { path: 'src/app.ts' } } } }));
  console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { path: 'src/app.ts' }, output: 'ok' } } }));
  console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Hello ' } }));
  console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: 'from agy.', usage: { input_tokens: 1000, output_tokens: 20, cache_read_tokens: 400, total_tokens: 1020 } } }));
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'Hello from agy.', usage: { input_tokens: 1000, output_tokens: 20, cache_read_tokens: 400, total_tokens: 1020 } } }));
} else {
  console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: 'Follow-up.', usage: { input_tokens: 300, output_tokens: 10, cache_read_tokens: 200, total_tokens: 310 } } }));
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'Follow-up.', usage: { input_tokens: 1300, output_tokens: 30, cache_read_tokens: 600, total_tokens: 1330 } } }));
}
`);
    chmodSync(bin, 0o755);
    vi.stubEnv('ISLX_AGY_BIN', bin);
    const { createDesktopProviderRouter, islxToolsServer } = await import('../electron/workspace-host-ipc');
    const router = createDesktopProviderRouter({
      getActiveRepoRoot: () => dir,
      stateDir: state,
      islxTools: (root) => islxToolsServer(ENGINE_ROOT, root, join(state, 'agent-tools')),
    });
    const tools: { id: string; name: string; done?: boolean; ok?: boolean }[] = [];
    let streamed = '';
    const first = await router['gemini-cli']({
      prompt: 'hi',
      session: { providerId: 'gemini-cli', modelId: 'gemini-4-neon', reasoningEffort: 'high' },
      onDelta: (d) => { streamed += d; },
      onTool: (t) => tools.push(t),
    });
    expect(first.text).toBe('Hello from agy.');
    expect(streamed).toBe('Hello from agy.');
    expect(first.providerSessionId).toBe('agy-conv-1');
    expect(first.tokensUsed).toBe(1020);
    expect(first.cachedTokens).toBe(400);
    expect(first.providerUsage).toMatchObject({ sessionId: 'agy-conv-1', total: 1020, cached: 400 });
    expect(tools).toEqual([
      expect.objectContaining({ id: 'agy_step_1', name: 'read_file' }),
      expect.objectContaining({ id: 'agy_step_1', done: true, ok: true }),
    ]);

    const second = await router['gemini-cli']({
      prompt: 'continue',
      session: {
        providerId: 'gemini-cli',
        modelId: 'gemini-pro-orchestrator-neon',
        reasoningEffort: 'high',
        providerSessionId: first.providerSessionId,
        providerUsage: first.providerUsage,
      },
    });
    expect(second.text).toBe('Follow-up.');
    expect(second.tokensUsed).toBe(310);
    expect(second.cachedTokens).toBe(200);
    expect(second.providerUsage).toMatchObject({ sessionId: 'agy-conv-1', total: 1330, cached: 600 });
    const { input, cacheRead, output } = second.usage!;
    expect(cacheRead).toBe(200);
    expect(input + cacheRead + output).toBe(310); // what this turn added, not the conversation again

    const [args1, args2] = readFileSync(seenArgs, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    expect(args1).toContain('--output-format');
    expect(args1).toContain('stream-json');
    expect(args1).toContain('--mode');
    expect(args1).toContain('accept-edits');
    expect(args1).toContain('--model');
    expect(args1).toContain('gemini-4-neon');
    expect(args1).toContain('--effort');
    expect(args1).toContain('high');
    expect(args2).toContain('--conversation');
    expect(args2).toContain('agy-conv-1');
    // Orchestrator models have fixed effort and must not receive --effort.
    expect(args2).not.toContain('--effort');
  });

  it('uses --mode plan in plan mode and propagates agy result errors', async () => {
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
    const dir = temp('islx-ws-');
    const bin = join(dir, 'fake-agy-err');
    writeFileSync(bin, `#!/usr/bin/env node
console.log(JSON.stringify({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'authentication required: run agy login' } }));
process.exit(1);
`);
    chmodSync(bin, 0o755);
    vi.stubEnv('ISLX_AGY_BIN', bin);
    const { agyTurnArgs, createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    expect(agyTurnArgs({ prompt: 'plan it', planning: true, modelId: 'default' })).toEqual([
      '-p', 'plan it', '--output-format', 'stream-json', '--mode', 'plan',
    ]);
    const router = createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir });
    await expect(router.gemini({ prompt: 'hi' })).rejects.toThrow(/not signed in|authentication required/i);
  });

  it('clamps Antigravity effort per model family and omits effort for Orchestrator', async () => {
    const { agyTurnArgs } = await import('../electron/workspace-host-ipc');
    expect(agyTurnArgs({ prompt: 'hi', modelId: 'gemini-4-neon', effort: 'max' })).toContain('--effort');
    expect(agyTurnArgs({ prompt: 'hi', modelId: 'gemini-4-neon', effort: 'max' })).toContain('xhigh');
    expect(agyTurnArgs({ prompt: 'hi', modelId: 'gemini-4-carbon', effort: 'xhigh' })).toContain('high');
    expect(agyTurnArgs({ prompt: 'hi', modelId: 'claude-opus-5-5', effort: 'xhigh' })).toContain('high');
    expect(agyTurnArgs({ prompt: 'hi', modelId: 'gemini-pro-orchestrator-neon', effort: 'high' })).not.toContain('--effort');
  });

});

it.runIf(process.env.ISLX_TEST_RESOURCES)('routes field previews and approvals locally through the desktop provider', async () => {
  const resources = process.env.ISLX_TEST_RESOURCES!;
  vi.stubEnv('SKIMPCODE_ISL_CORE', join(resources, 'isl-compiler'));
  const root = temp('islx-provider-contract-');
  const contract = join(root, 'app.isl');
  const source = JSON.parse(readFileSync(join(ENGINE_ROOT, 'docs/audits/2026-12-12-isl-proposals.json'), 'utf8')).rows.find((r: { id: string }) => r.id === 'plumbline').isl;
  writeFileSync(contract, source);
  const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
  const router = createDesktopProviderRouter({
    getActiveRepoRoot: () => root,
    stateDir: root,
    islWorker: join(resources, 'shared/isl/preview-worker.mjs'),
  });
  const out = await router.codex({ prompt: '/isl-field app.isl Project.warranty_end Date', skimmer: true });
  expect(out.modelInvoked).toBe(false);
  expect(out.tokensUsed).toBe(0);
  expect(readFileSync(contract,'utf8')).toBe(source);
  const approval = out.text.match(/\/isl-apply [a-f0-9]{16}/)![0];
  const applied = await router.codex({ prompt: approval, skimmer: true });
  expect(applied.modelInvoked).toBe(false);
  expect(readFileSync(contract,'utf8')).toContain('warranty_end: Date?');
}, 30000);


/**
 * Plays Claude Code in `-p` mode asking permission for `npm test`: it starts the ISLX server from --mcp-config and asks
 * the --permission-prompt-tool, the way Claude Code does, then runs the command only if the answer is allow.
 */
const FAKE_CLAUDE = `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1]; };
const say = (ev) => process.stdout.write(JSON.stringify(ev) + '\\n');
const finish = (ok, text) => {
  say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: !ok, content: text }] } });
  say({ type: 'result', result: ok ? 'Tests pass.' : 'Could not run the tests.', usage: {} });
};
say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } });
const tool = flag('--permission-prompt-tool');
if (!tool || !tool.startsWith('mcp__islx__')) { finish(false, 'This command requires approval'); return; }
const islx = JSON.parse(flag('--mcp-config')).mcpServers.islx;
const server = spawn(islx.command, islx.args, { env: { ...process.env, ...islx.env }, stdio: ['pipe', 'pipe', 'ignore'] });
let buf = '';
server.stdout.on('data', (c) => {
  buf += c;
  for (let i; (i = buf.indexOf('\\n')) >= 0; buf = buf.slice(i + 1)) {
    const msg = JSON.parse(buf.slice(0, i));
    if (msg.id !== 2) continue;
    const answer = msg.result ? JSON.parse(msg.result.content[0].text) : { behavior: 'deny', message: msg.error.message };
    server.kill();
    if (answer.behavior === 'allow') finish(true, '# pass 1\\n# fail 0');
    else finish(false, answer.message);
  }
});
const send = (m) => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } } });
send({ method: 'notifications/initialized' });
send({ id: 2, method: 'tools/call', params: { name: tool.slice('mcp__islx__'.length), arguments: { tool_name: 'Bash', input: { command: 'npm test' }, tool_use_id: 't1' } } });
`;

describe('Claude Code turns', () => {
  it("asks the user in the app before a command Claude's permission mode would refuse, and runs it once allowed", async () => {
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
    const dir = temp('islx-ws-');
    const state = temp('islx-state-');
    const bin = join(dir, 'fake-claude');
    writeFileSync(bin, FAKE_CLAUDE);
    chmodSync(bin, 0o755);
    vi.stubEnv('ISLX_CLAUDE_BIN', bin);
    const { startBrowserBridge } = await import('../electron/workspace-browser-bridge');
    const asked: unknown[] = [];
    const bridge = await startBrowserBridge(
      { open: async (url) => ({ url, title: '' }), read: async () => ({ url: '', title: '', text: '', items: [] }) as never, act: async () => ({ ok: true, message: '' }) },
      undefined,
      async (req) => { asked.push(req); return true; },
    );
    const { createDesktopProviderRouter, islxToolsServer } = await import('../electron/workspace-host-ipc');
    const steps: { id: string; name: string; done?: boolean; ok?: boolean; output?: string }[] = [];
    const out = await createDesktopProviderRouter({
      getActiveRepoRoot: () => dir,
      stateDir: state,
      islxTools: (root) => islxToolsServer(ENGINE_ROOT, root, join(state, 'agent-tools'), bridge),
    })['claude-code']({ prompt: 'add a test and run the tests', onTool: (s) => steps.push(s) });

    // The prompt reached the user in the app, rather than ending as "This command requires approval".
    expect(asked).toEqual([{ tool: 'Bash', input: { command: 'npm test' }, fromClaude: true }]);
    const ran = steps.find((s) => s.id === 't1' && s.done);
    expect(ran?.ok).toBe(true);
    expect(ran?.output).toContain('# pass 1');
    expect(out.text).toBe('Tests pass.');
  }, 20_000);
});

describe('Skimmer-only ISLX', () => {
  it('keeps ISLX tools, their protocol and ISL commands for Skimmer, and the app tools for everyone', async () => {
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
    const dir = temp('islx-strip-');
    const state = temp('islx-strip-state-');
    const claudeArgs = join(dir, 'claude-args.json');
    const codexArgs = join(dir, 'codex-args.json');
    const claudeBin = join(dir, 'fake-claude');
    const codexBin = join(dir, 'fake-codex');
    writeFileSync(claudeBin, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(claudeArgs)}, JSON.stringify(process.argv.slice(2)));
process.stdin.once('data', () => {
  console.log(JSON.stringify({ type: 'result', result: 'ok', usage: {} }));
});
`, { mode: 0o755 });
    writeFileSync(codexBin, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(codexArgs)}, JSON.stringify(process.argv.slice(2)));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }));
`, { mode: 0o755 });
    vi.stubEnv('ISLX_CLAUDE_BIN', claudeBin);
    vi.stubEnv('ISLX_CODEX_BIN', codexBin);
    vi.stubEnv('CODEX_HOME', join(dir, 'no-codex'));
    vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'no-accounts.json'));
    const { startBrowserBridge } = await import('../electron/workspace-browser-bridge');
    const bridge = await startBrowserBridge(
      { open: async (url) => ({ url, title: '' }), read: async () => ({ url: '', title: '', text: '', items: [] }) as never, act: async () => ({ ok: true, message: '' }) },
      undefined,
      async () => true,
    );
    const { createDesktopProviderRouter, islxToolsServer } = await import('../electron/workspace-host-ipc');
    const router = createDesktopProviderRouter({
      getActiveRepoRoot: () => dir, stateDir: state,
      islxTools: (root) => islxToolsServer(ENGINE_ROOT, root, join(state, 'agent-tools'), bridge),
    });
    await router['claude-code']({ prompt: 'check jargonaut minimum permissions' });
    const cArgs: string[] = JSON.parse(readFileSync(claudeArgs, 'utf8'));
    const cTools = JSON.parse(cArgs[cArgs.indexOf('--mcp-config') + 1]!).mcpServers.islx.env.ISLX_MCP_TOOLS;
    const cSys = cArgs[cArgs.indexOf('--append-system-prompt') + 1]!;
    expect(cTools).toContain('islx_approve');
    expect(cTools).not.toMatch(/islx_resolve|islx_execute|islx_exo_skill_run|islx_vibecheck_audit|islx_multimodal_witness|islx_jargonaut_permissions/);
    expect(cTools).toContain('islx_browser');
    expect(cSys).toContain('islx_browser:');
    expect(cSys).not.toMatch(/For ISL apps|Preserve ISLX|Only ShipGate|islx_resolve/);

    await router.codex({ prompt: 'explain foo' });
    const xArgs: string[] = JSON.parse(readFileSync(codexArgs, 'utf8'));
    const xEnv = xArgs.find(a => a.startsWith('mcp_servers.islx.env='))!;
    const xPrompt = xArgs.at(-1)!;
    expect(xEnv).not.toMatch(/islx_approve|islx_resolve|islx_execute|islx_exo_skill_run|islx_vibecheck_audit|islx_multimodal_witness|islx_jargonaut_permissions/);
    expect(xPrompt).not.toMatch(/For ISL apps|Preserve ISLX|Only ShipGate|islx_resolve/);

    // Without a browser bridge, OpenRouter/Claude get no ISLX MCP tools at all.
    vi.stubEnv('ISLX_CODEX_BIN', '');
    saveKey(dir, 'openrouter.key');
    const seen: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u, init) => {
      seen.push(JSON.parse(String(init?.body)));
      return sse([{ choices: [{ delta: { content: 'plain' } }] }]);
    }));
    const bare = createDesktopProviderRouter({
      getActiveRepoRoot: () => dir, stateDir: dir,
      islxTools: (root) => islxToolsServer(ENGINE_ROOT, root, join(state, 'agent-tools')),
    });
    await bare.openrouter({ prompt: 'hi' });
    expect(seen[0].tools).toBeUndefined();
    expect(seen[0].messages[0].content).not.toMatch(/ISLX|ShipGate/);

    // ISL commands refuse locally without invoking the model.
    expect(await bare.codex({ prompt: '/isl-field app.isl Task.due Date' })).toMatchObject({ modelInvoked: false, text: expect.stringContaining('only available with Agent SKIM1.0') });
    expect(await bare.codex({ prompt: '/build-app notes' })).toMatchObject({ modelInvoked: false, text: expect.stringContaining('only available with Agent SKIM1.0') });
  });
});
