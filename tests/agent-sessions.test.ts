import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readAgentSessions } from '../electron/agent-sessions';

it('counts what a person asked Claude Code and Codex, once each, and keeps no prompt', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agent-sessions-'));
  const put = (path: string, rows: object[]) => {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    return file;
  };
  const says = (uuid: string, content: unknown, more = {}) => ({ type: 'user', uuid, entrypoint: 'claude-desktop', cwd: '/work', message: { role: 'user', content }, ...more });
  const user = (timestamp: string, text: string) => ({ timestamp, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
  try {
    const cache = join(home, 'state', 'agent-sessions.json');
    expect((await readAgentSessions(cache, home, join(home, '.codex'))).claude.sessions).toBe(0);
    put('.claude/history.jsonl', [
      { sessionId: 'cli', timestamp: 1, project: '/work', display: 'fix the SECRET bug' },
      { sessionId: 'cli', timestamp: 2, project: '/work', display: '/clear' },
      { sessionId: 'tmp', timestamp: 3, project: '/private/tmp/x', display: 'add tests' },
    ]);
    put('.claude/projects/a/cli.jsonl', [says('c1', 'fix the SECRET bug', { entrypoint: 'cli' })]); // the same session again
    const app = [
      says('u1', 'add tests'), says('u2', [{ type: 'text', text: '<system-reminder>build</system-reminder>' }, { type: 'text', text: 'refactor it' }]),
      says('u3', [{ type: 'tool_result', tool_use_id: 't', content: 'fix' }]), says('u4', 'fix', { isMeta: true }),
      says('u5', '<command-name>/x</command-name>'), says('u6', 'fix', { origin: { kind: 'task-notification' } }),
    ];
    const transcript = put('.claude/projects/a/app.jsonl', app);
    put('.claude/projects/a/fork.jsonl', app); // a fork that was never used
    put('.claude/projects/a/sdk.jsonl', [says('s1', 'fix', { entrypoint: 'sdk-cli' })]);
    put('.claude/projects/a/app/subagents/x.jsonl', [says('x1', 'fix')]);
    const id = '00000000-0000-4000-8000-000000000001';
    put(`.codex/sessions/2026/12/21/rollout-${id}.jsonl`, [{ type: 'session_meta', payload: { originator: 'Codex Desktop', source: 'vscode', cwd: '/work' } },
      user('t1', '# AGENTS.md instructions'), user('t2', 'tidy the css')]);
    put('.codex/sessions/2026/12/21/rollout-exec.jsonl', [{ type: 'session_meta', payload: { originator: 'codex_exec', source: 'exec', cwd: '/work' } }, user('t3', 'fix')]);
    const none = { testing: 0, debugging: 0, design: 0, refactoring: 0, building: 0 };
    const counts = { claude: { ...none, sessions: 2, turns: 3, debugging: 1, testing: 1, refactoring: 1, building: 1 }, codex: { ...none, sessions: 1, turns: 1, design: 1 } };
    const read = () => readAgentSessions(cache, home, join(home, '.codex'));
    expect(await read()).toMatchObject(counts);
    expect(readFileSync(cache, 'utf8')).not.toMatch(/SECRET|refactor it|tidy/);
    // Claude Code deletes old transcripts. The session still happened.
    rmSync(transcript);
    expect(await read()).toMatchObject(counts);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

/* How someone builds: what the agents' replies add to the counts. */
let home: string;
const NOW = Date.parse('2026-12-24T12:00:00Z');
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'agent-habits-')); });
afterEach(() => rmSync(home, { recursive: true, force: true }));
const cacheFile = () => join(home, 'state', 'agent-sessions.json');
const read = (now = NOW) => readAgentSessions(cacheFile(), home, join(home, '.codex'), now);
function put(path: string, rows: object[]) {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return file;
}
const at = (minute: number) => new Date(NOW - 86_400_000 + minute * 60_000).toISOString();
const ask = (uuid: string, minute: number, content = 'tidy the SECRET page', more = {}) =>
  ({ type: 'user', uuid, timestamp: at(minute), entrypoint: 'claude-desktop', cwd: '/work/acme', message: { role: 'user', content }, ...more });
const reply = (id: string, content: object[] = [{ type: 'text', text: 'a SECRET reply' }], model = 'claude-opus-5-5', more = {}) =>
  ({ type: 'assistant', message: { id, model, role: 'assistant', content }, ...more });
const tool = (name: string, input: object = {}) => ({ type: 'tool_use', id: 't', name, input });
const claude = (name: string, rows: object[]) => put(`.claude/projects/a/${name}.jsonl`, rows);
const codexId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const codex = (n: number, rows: object[], cwd = '/work/acme') => put(`.codex/sessions/2026/12/23/rollout-${codexId(n)}.jsonl`,
  [{ type: 'session_meta', payload: { originator: 'Codex Desktop', source: 'vscode', cwd } }, ...rows]);
const says = (role: string, minute: number, text: string) => ({ timestamp: at(minute), type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });

it('reads models, skills, planning and subagents from the replies, and keeps no text', async () => {
  for (let i = 0; i < 20; i++) claude('s' + i, [ask('u' + i, i * 20),
    reply('m1', [tool('Skill', { skill: 'superpowers:brainstorming' })]), reply('m1', [tool('Agent', { prompt: 'SECRET' })]),
    reply('m2', undefined, 'claude-sonnet-5-5'), reply('m2', undefined, 'claude-sonnet-5-5'), reply('m3'), reply('m4', undefined, '<synthetic>')]);
  const { builder } = await read();
  expect(builder.skills).toEqual([{ name: 'superpowers:brainstorming', sessions: 20 }]);
  expect(builder.habits).toEqual({ type: 'planner', share: 100, sessions: 20, together: 0, planned: 100, delegated: 100, models: [{ name: 'Opus 5.5', share: 100 }], traits: expect.any(Object) });
  expect(readFileSync(cacheFile(), 'utf8')).not.toMatch(/SECRET/);
});

it('sees sessions worked on at the same time, across Claude Code and Codex', async () => {
  for (let i = 0; i < 10; i++) { claude('s' + i, [ask('u' + i, i * 20), reply('m'), ask('v' + i, i * 20 + 3)]); codex(i, [says('user', i * 20 + 1, 'and this')]); }
  expect((await read()).builder.habits).toMatchObject({ type: 'conductor', together: 100, sessions: 20 });
});

it('reads the model and the skill a Codex session uses', async () => {
  for (let i = 0; i < 20; i++) codex(i, [{ type: 'turn_context', payload: { model: 'gpt-6.3-astra' } }, says('user', i * 20, 'go'), says('assistant', i * 20 + 1, 'ok'),
    { type: 'turn_context', payload: { model: 'codex-auto-review' } }, says('assistant', i * 20 + 2, 'ok'), says('assistant', i * 20 + 2, 'ok'),
    ...(i ? [] : [{ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'cat ~/.codex/skills/tidy/SKILL.md' } },
      { type: 'response_item', payload: { type: 'custom_tool_call_output', output: 'see /skills/other/SKILL.md' } }])]);
  const { builder } = await read();
  expect(builder.skills).toEqual([{ name: 'tidy', sessions: 1 }]);
  expect(builder.habits!.models).toEqual([{ name: 'GPT-6.3 Astra', share: 100 }]);
  expect(builder.habits).not.toHaveProperty('planned');
});

it('counts habits for 90 days, and totals for good', async () => {
  for (let i = 0; i < 20; i++) claude('s' + i, [ask('u' + i, i), reply('m', [tool('Skill', { skill: 'x' })])]);
  expect((await read()).builder.skills).toHaveLength(1);
  const later = await read(NOW + 91 * 86_400_000);
  expect(later.builder).toMatchObject({ habits: { sessions: 0 }, skills: [] });
  expect(later.claude.sessions).toBe(20);
});

it('reads files an older version scanned once more, and then leaves them alone', async () => {
  const file = claude('s', [ask('u', 0), reply('m', [tool('Skill', { skill: 'x' })])]);
  const { size, mtimeMs } = statSync(file);
  mkdirSync(dirname(cacheFile()), { recursive: true });
  writeFileSync(cacheFile(), JSON.stringify({ [file]: { size, mtime: mtimeMs, sessions: { s: [['u', 0]] } } }));
  expect((await read(Date.now())).claude.sessions).toBe(1);
  expect(JSON.parse(readFileSync(cacheFile(), 'utf8'))[file].skills).toEqual(['x']);
  const written = statSync(cacheFile()).mtimeMs;
  await read(Date.now());
  expect(statSync(cacheFile()).mtimeMs).toBe(written);
});

it('leaves out program runs, subagents, temporary folders and a fork nobody used', async () => {
  const skill = (name: string) => reply('m', [tool('Skill', { skill: name })]);
  claude('mine', [ask('u1', 0), skill('mine')]);
  claude('mine-fork', [ask('u1', 0), skill('mine')]);
  claude('sdk', [ask('u2', 0, 'go', { entrypoint: 'sdk-cli' }), skill('sdk')]);
  claude('temp', [ask('u3', 0, 'go', { cwd: '/private/tmp/x' }), skill('temp')]);
  claude('side', [ask('u4', 0), reply('m', [tool('Skill', { skill: 'side' })], undefined, { isSidechain: true })]);
  put('.claude/projects/a/mine/subagents/x.jsonl', [ask('u5', 0), skill('sub')]);
  expect((await read()).builder.skills).toEqual([{ name: 'mine', sessions: 1 }]);
});

it('counts how long and what kind of request each was, without what was pasted, and never keeps the words', async () => {
  const say = (n: number, content: unknown) => ({ type: 'user', uuid: `t${n}`, entrypoint: 'cli', cwd: '/work/acme', timestamp: '2026-12-23T10:00:00Z', message: { role: 'user', content } });
  const reply = (n: number) => ({ type: 'assistant', message: { id: 'm' + n, model: 'claude-opus-5-5', content: [] } });
  for (let i = 0; i < 20; i++) {
    put(`.claude/projects/a/${i}.jsonl`, [say(i, i < 10 ? [{ type: 'image' }, { type: 'text', text: 'please verify SECRETWORD' }]
      : 'why red\n<pasted_content id="1">no wait, thanks for these many words</pasted_content id="1">'), reply(1), reply(2), reply(3)]);
  }
  const { traits } = (await read()).builder.habits!;
  expect(traits).toMatchObject({ words: 2, replies: 3, asks: 50, checks: 50, thanks: 50, shows: 50, steers: 0, projects: 1 });
  expect(readFileSync(cacheFile(), 'utf8')).not.toContain('SECRETWORD');
});
