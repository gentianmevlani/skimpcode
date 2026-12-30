import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickAvailableRoute } from '../bin/tui/engine.mjs';
import { findStarvedReaders, startWatchdog } from '../shared/agent-runtime/watchdog.mjs';
import { resetTime, usageLimit } from '../shared/agent-runtime/limits.mjs';

const CLI = process.env.SKIMPCODE_CLI || join(import.meta.dirname, '../bin/skimpcode.mjs');
const CODEX_LIMIT = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at Dec 26th, 2099 4:29 PM.';

describe('routing past a provider that is out of quota', () => {
  const ask = { prompt: 'fix the failing test', agentModeId: 'build' };

  it('moves to another plan, and never to an API key or a local model by itself', () => {
    const availability = { codex: true, claude: true, anthropic: true, ollama: true };
    expect(pickAvailableRoute({ ...ask, availability, limited: new Map() })).toMatchObject({ provider: 'codex' });
    expect(pickAvailableRoute({ ...ask, availability, limited: new Set(['codex']) })).toMatchObject({ provider: 'claude', model: 'sonnet', instead: 'codex' });
    expect(pickAvailableRoute({ ...ask, availability, limited: new Set(['codex', 'claude']) })).toMatchObject({ provider: 'codex', exhausted: true });
    // Without any plan, an API key is still auto's normal first choice.
    expect(pickAvailableRoute({ ...ask, availability: { anthropic: true }, limited: new Set(['codex']) })).toMatchObject({ provider: 'anthropic' });
  });
});

describe('failover in the CLI', () => {
  let dir: string;
  const fake = (name: string, lines: object[], code = 0) => {
    const script = [
      `#!${process.execPath}`,
      "if (process.argv.includes('--help')) process.exit();", // asked what it can do, which is not a turn
      `require('node:fs').appendFileSync(${JSON.stringify(join(dir, 'calls'))}, '${name}\\n');`,
      ...lines.map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`),
      `process.exitCode = ${code};`,
    ].join('\n');
    writeFileSync(join(dir, name), script, { mode: 0o755 });
  };
  const limitedCodex = () => fake('codex', [{ type: 'turn.failed', error: { message: CODEX_LIMIT } }], 1);
  const calls = () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : []);
  const cli = (...args: string[]) => {
    const { CODEX_HOME, CLAUDE_CONFIG_DIR, ISLX_ACCOUNTS_FILE, XAI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, CEREBRAS_API_KEY, ...rest } = process.env;
    const env = {
      ...rest,
      HOME: dir,
      OLLAMA_HOST: 'http://127.0.0.1:9',
      ISLX_CODEX_BIN: join(dir, 'codex'),
      ISLX_CLAUDE_BIN: join(dir, 'claude'),
      ISLX_AGY_BIN: join(dir, 'agy'),
    };
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: join(dir, 'repo'), encoding: 'utf8', env, input: '', timeout: 20_000 });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const auto = () => {
    const r = cli('exec', '--json', '--provider', 'auto', 'fix the failing test');
    return JSON.parse(r.stdout);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'skimp-limits-'));
    mkdirSync(join(dir, 'repo'));
    limitedCodex();
    fake('claude', [{ type: 'result', result: 'Done by Claude.' }]);
    fake('agy', [{ event: 'result', result: { status: 'SUCCESS', response: 'Done by agy.' } }]);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('finishes the turn on the next plan, then skips the limited one until it resets', () => {
    expect(auto()).toMatchObject({ ok: true, provider: 'claude', output: 'Done by Claude.', failedOver: ['codex'] });
    expect(calls()).toEqual(['codex', 'claude']);

    const again = cli('exec', '--provider', 'auto', 'fix the failing test');
    expect(again.stdout.trim()).toBe('Done by Claude.');
    expect(again.stderr).toContain('Codex is out of quota until Dec 26, 4:29 PM. Auto is using claude/sonnet.');
    expect(calls()).toEqual(['codex', 'claude', 'claude']);
    expect(cli('doctor').stdout).toMatch(/codex\s+out of quota until Dec 26, 4:29 PM; auto skips it/);
  });

  it('keeps a chosen provider, explains the limit, and uses it again once it works', () => {
    const pinned = JSON.parse(cli('exec', '--json', '-m', 'codex', 'fix it').stdout);
    expect(pinned).toMatchObject({ ok: false, provider: 'codex' });
    expect(pinned.error).toContain('Choose Auto or another model to keep going.');
    expect(calls()).toEqual(['codex']);

    fake('codex', [{ type: 'item.completed', item: { type: 'agent_message', text: 'Done by Codex.' } }, { type: 'turn.completed' }]);
    expect(JSON.parse(cli('exec', '--json', '-m', 'codex', 'fix it').stdout).ok).toBe(true);
    expect(auto()).toMatchObject({ ok: true, provider: 'codex' });
  });

  it('starts a new paragraph after a step, so replies do not run together', () => {
    const text = (part: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: part } } });
    fake('claude', [
      text('I will fix'), text(' it.'),
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'a.js' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } },
      text('Fixed.'),
      { type: 'result', result: 'Fixed.' },
    ]);
    expect(cli('exec', '-m', 'claude', 'fix it').stdout).toBe('I will fix it.\n\nFixed.\n');
  });

  it('does not run a turn again on another provider after work has started', () => {
    fake('codex', [
      { type: 'item.started', item: { id: '1', type: 'command_execution', command: 'npm run migrate' } },
      { type: 'turn.failed', error: { message: CODEX_LIMIT } },
    ], 1);
    expect(auto()).toMatchObject({ ok: false, provider: 'codex' });
    expect(calls()).toEqual(['codex']);
  });

  it('hands off mid-turn with full step & file context across plans when --carry-on is enabled', () => {
    const promptLog = join(dir, 'claude-handoff-prompt.txt');
    writeFileSync(
      join(dir, 'codex'),
      `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
if (process.argv.includes('--help')) process.exit();
fs.appendFileSync(${JSON.stringify(join(dir, 'calls'))}, 'codex\\n');
fs.writeFileSync(path.join(process.cwd(), 'partial.js'), 'export const step1 = true;\\n');
console.log(JSON.stringify({ type: 'item.completed', item: { id: '1', type: 'file_change', changes: [{ path: 'partial.js', kind: 'add' }] } }));
console.log(JSON.stringify({ type: 'item.completed', item: { id: '2', type: 'agent_message', text: 'Wrote partial.js before cap.' } }));
console.log(JSON.stringify({ type: 'turn.failed', error: { message: ${JSON.stringify(CODEX_LIMIT)} } }));
process.exitCode = 1;
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(dir, 'claude'),
      `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(join(dir, 'calls'))}, 'claude\\n');
fs.writeFileSync(${JSON.stringify(promptLog)}, fs.readFileSync(0, 'utf8'));
console.log(JSON.stringify({ type: 'result', result: 'Finished remaining work cleanly on Claude.' }));
`,
      { mode: 0o755 },
    );

    const r = cli('exec', '--json', '--provider', 'auto', '--carry-on', 'implement partial.js and final.js');
    const parsed = JSON.parse(r.stdout);
    expect(parsed).toMatchObject({
      ok: true,
      provider: 'claude',
      output: 'Finished remaining work cleanly on Claude.',
      failedOver: ['codex'],
    });
    expect(calls()).toEqual(['codex', 'claude']);
    const receivedPrompt = readFileSync(promptLog, 'utf8');
    expect(receivedPrompt).toContain('Codex ran out of usage while working on this request');
    expect(receivedPrompt).toContain('Do not start over');
    expect(receivedPrompt).toContain('partial.js');
    expect(receivedPrompt).toContain('Wrote partial.js before cap.');
  });

  it('says so when every plan is out, trying each once', () => {
    fake('claude', [{ type: 'result', result: "You've hit your 5-hour limit · resets in 2 hours" }], 1);
    fake('agy', [{ event: 'result', result: { status: 'ERROR', error: 'RESOURCE_EXHAUSTED' } }], 1);
    const res = auto();
    expect(res).toMatchObject({ ok: false, failedOver: ['codex', 'claude', 'agy'] });
    expect(res.error).toMatch(/Out of quota: Codex until Dec 26, 4:29 PM, Claude Code until .+, Antigravity\./);
    expect(calls()).toEqual(['codex', 'claude', 'agy']);
  });
});

describe('extra logins from the desktop app', () => {
  let dir: string;
  const spare = () => join(dir, 'spare');
  const save = (name: string, data: object) => writeFileSync(join(dir, '.islx-commercial', name), JSON.stringify(data));
  const calls = () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const exec = (...args: string[]) => {
    const env = { PATH: process.env.PATH, HOME: dir, OLLAMA_HOST: 'http://127.0.0.1:9', ISLX_CODEX_BIN: join(dir, 'none'), ISLX_CLAUDE_BIN: join(dir, 'claude'), ISLX_AGY_BIN: join(dir, 'none') };
    const r = spawnSync(process.execPath, [CLI, 'exec', '-m', 'claude/sonnet', ...args], { cwd: join(dir, 'repo'), encoding: 'utf8', env, input: '', timeout: 20_000 });
    return { code: r.status, stdout: r.stdout.trim(), stderr: r.stderr };
  };
  /** Claude Code whose normal login fails with `problem`, while the spare one answers. */
  const fakeClaude = (problem: string) =>
    writeFileSync(join(dir, 'claude'), `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const login = process.env.CLAUDE_CONFIG_DIR || '';
const args = process.argv.slice(2);
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : '';
appendFileSync(${JSON.stringify(join(dir, 'calls'))}, JSON.stringify({ login, resume, prompt: readFileSync(0, 'utf8') }) + '\\n');
const problem = login ? '' : ${JSON.stringify(problem)};
console.log(JSON.stringify({ type: 'result', session_id: login ? 'spare-1' : 'normal-1', result: problem || 'Done.' }));
process.exitCode = problem ? 1 : 0;
`, { mode: 0o755 });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'skimp-logins-'));
    for (const name of ['repo', 'spare', '.islx-commercial']) mkdirSync(join(dir, name));
    save('agent-accounts.json', { 'claude-code': [{ id: 'acct_1', label: 'Work', dir: spare() }] });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('moves to the next login at a limit, then stays with the one that has the conversation', () => {
    fakeClaude("You've hit your 5-hour limit · resets in 2 hours");
    const first = exec('fix it');
    expect(first).toMatchObject({ code: 0, stdout: 'Done.' });
    expect(first.stderr).toMatch(/your login is out of quota until .+\. Using Work\./);
    expect(exec('-c', 'now test it')).toMatchObject({ code: 0, stdout: 'Done.' });
    expect(calls().map(({ login, resume }) => [login, resume])).toEqual([['', ''], [spare(), ''], [spare(), 'spare-1']]);
  });

  it('skips logins that are signed out, or that the desktop app knows are used up', () => {
    fakeClaude('Not logged in · Please run /login');
    expect(exec('fix it')).toMatchObject({ code: 0, stdout: 'Done.' });
    rmSync(join(dir, 'calls'));
    save('agent-accounts-state.json', { out: { 'claude-code:default': Date.now() + 3_600_000 } });
    expect(exec('fix it').code).toBe(0);
    expect(calls().map(({ login }) => login)).toEqual([spare()]);
  });

  it('starts over from our own history when the agent has lost the conversation', () => {
    fakeClaude('');
    expect(exec('remember the word plum').code).toBe(0);
    writeFileSync(join(dir, 'claude'), readFileSync(join(dir, 'claude'), 'utf8').replace("const problem = login ? '' : \"\"", "const problem = resume ? 'No conversation found with session ID: normal-1' : ''"));
    expect(exec('-c', 'which word?')).toMatchObject({ code: 0, stdout: 'Done.' });
    const [, resumed, fresh] = calls();
    expect([resumed.resume, fresh.resume]).toEqual(['normal-1', '']);
    expect(resumed.prompt).not.toContain('plum');
    expect(fresh.prompt).toContain('remember the word plum');
  });
});

describe('stall watchdog', () => {
  const ps = (rows: string[]) => rows.join('\n');

  it('finds only a bare cat that is alone in its shell, below the agent', () => {
    const agent = '  100     1    05:00 claude -p';
    const shell = '  200   100    00:20 /bin/zsh -c cat > t.mjs; node t.mjs';
    const cat = '  300   200    00:20 cat';
    expect(findStarvedReaders(ps([agent, shell, cat]), 100)).toEqual([300]);
    expect(findStarvedReaders(ps([agent, shell, '  300   200 01-00:00:00 /bin/cat']), 100)).toEqual([300]);
    expect(findStarvedReaders(ps([agent, shell, cat, '  301   200    00:20 npm test']), 100)).toEqual([]); // npm test | cat
    expect(findStarvedReaders(ps([agent, shell, '  300   200    00:20 cat big.log']), 100)).toEqual([]);
    expect(findStarvedReaders(ps([agent, shell, '  300   200    00:03 cat']), 100)).toEqual([]);
    expect(findStarvedReaders(ps([agent, '  200     1    00:20 zsh', cat]), 100)).toEqual([]); // someone else's cat
  });

  it('stops a real starved cat so the rest of the command runs', async () => {
    if (process.platform === 'win32') return;
    // stdin stays open and empty, as Claude Code leaves it.
    const child = spawn('/bin/sh', ['-c', '/bin/sh -c "cat > /dev/null; echo after"; echo end'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const notices: string[] = [];
    const dog = startWatchdog({ pid: child.pid!, onNotice: (text: string) => notices.push(text), tickMs: 200, noticeMs: 500, starvedSeconds: 1 });
    dog.tool({ id: '1', name: 'Bash', target: 'cat > t.mjs', done: false });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    await new Promise((done) => child.on('close', done));
    dog.stop();
    expect(out).toBe('after\nend\n');
    expect(notices.filter((n) => n.startsWith('Still running'))).toHaveLength(1);
    expect(notices.some((n) => n.startsWith('Stopped a `cat`'))).toBe(true);
  }, 15_000);
});

it('reads the Antigravity plan quota and its reset span', () => {
  const said = 'Antigravity: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 49h39m49s.';
  expect(usageLimit(said).limited).toBe(true);
  expect(resetTime(said, 0)).toBe((49 * 60 + 39) * 60_000);
});

it('counts a fast brain that is out of credit as a limit, so another brain takes over', () => {
  expect(usageLimit('Cerebras fast motor 402: no response').limited).toBe(true);
});
