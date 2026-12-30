import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReviewSource } from '../electron/agent-sessions';
import { createBuilderReview, excerpt, sampleSources } from '../electron/builder-review';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'builder-review-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const source = (n: number, over: Partial<ReviewSource> = {}): ReviewSource => ({ agent: 'claude', file: join(dir, n + '.jsonl'), project: 'p' + n, prompts: 5, last: n, ...over });
const rows = (file: string, list: object[]) => writeFileSync(file, list.map(row => JSON.stringify(row)).join('\n'));
const ask = (content: unknown, more = {}) => ({ type: 'user', uuid: 'u' + Math.random(), timestamp: '2026-12-23T10:00:00Z', entrypoint: 'cli', cwd: '/work/acme', message: { role: 'user', content }, ...more });
const reply = (...content: object[]) => ({ type: 'assistant', message: { id: 'm', model: 'claude-opus-5-5', content } });
const text = (value: string) => ({ type: 'text', text: value });
const point = (line = 'Checks each piece.') => ({ title: 'Checks', line, moment: 'Asked for a test before the fix.' });
const answer = JSON.stringify({ strengths: [point()], improve: [point('Could say what done looks like.')] });
/** A review over 3 Claude and 2 Codex sessions, answered by `run`. */
function setup(run = vi.fn(async (..._: unknown[]) => answer), over = {}) {
  const sources = [1, 2, 3, 4, 5].map(n => source(n, n > 3 ? { agent: 'codex' } : {}));
  for (const s of sources) {
    rows(s.file, s.agent === 'claude' ? [ask('claude prompt ' + s.project)]
      : [{ type: 'session_meta', payload: { originator: 'Codex Desktop', source: 'vscode', cwd: '/work/x' } },
        { timestamp: '2026-12-23T10:00:00Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'codex prompt ' + s.project }] } }]);
  }
  return { run, review: createBuilderReview({ stateDir: dir, sources: async () => sources, run: run as never, installed: () => ['claude', 'codex'], ...over }) };
}

it('samples four sessions per project and 24 in all, the busiest first', () => {
  const busy = Array.from({ length: 10 }, (_, n) => source(n, { project: 'one', prompts: 100 - n }));
  const rest = Array.from({ length: 30 }, (_, n) => source(100 + n, { prompts: 10 }));
  const picked = sampleSources([...rest, ...busy, source(999, { agent: 'codex', prompts: 1000 })], 'claude');
  expect(picked).toHaveLength(24);
  expect(picked.filter(s => s.project === 'one').map(s => s.prompts)).toEqual([100, 99, 98, 97]);
  expect(picked.every(s => s.agent === 'claude')).toBe(true);
});

it('takes what was typed with the start of the reply before it, and leaves out code, tool output and keys', async () => {
  const s = source(1);
  rows(s.file, [ask('build the login'), reply(text('First part. ' + 'x'.repeat(400) + ' TAIL')), reply({ type: 'tool_use', name: 'Bash', input: { command: 'cat TOOLINPUT' } }),
    ask([{ type: 'tool_result', tool_use_id: 't', content: 'TOOLOUTPUT' }]), reply(text('Done:\n```ts\nconst CODEBLOCK = 1;\n```\nAll set.')),
    ask('now use sk-abcdefghijklmnop1234 and mail me@acme.co\n```\nPASTEDCODE\n```'), ask('sidechain', { isSidechain: true })]);
  const out = await excerpt(s);
  for (const part of ['build the login', 'All set.', 'now use']) expect(out).toContain(part);
  for (const part of ['TAIL', 'TOOLINPUT', 'TOOLOUTPUT', 'CODEBLOCK', 'PASTEDCODE', 'sk-abc', 'me@acme.co', 'sidechain']) expect(out).not.toContain(part);
});

it('keeps an excerpt under 2,500 bytes, whatever the language', async () => {
  const s = source(1);
  rows(s.file, Array.from({ length: 80 }, (_, i) => ask(`${i} ${'日本語'.repeat(30)}`)));
  expect(Buffer.byteLength(await excerpt(s))).toBeLessThanOrEqual(2500);
});

it('asks only the agent with more sessions, about its own sessions', async () => {
  const { review, run } = setup();
  expect(await review({ op: 'state' })).toEqual({ plan: { agent: 'claude', sessions: 3 }, running: false });
  expect(run).not.toHaveBeenCalled();
  const state = await review({ op: 'run' });
  expect(state).toMatchObject({ running: false, review: { agent: 'claude', sessions: 3, strengths: [point()] } });
  expect(run).toHaveBeenCalledTimes(1);
  const [agent, folder, prompt] = run.mock.calls[0] as unknown as [string, string, string];
  expect(agent).toBe('claude');
  expect(prompt).toContain('claude prompt p1');
  expect(prompt).not.toContain('codex prompt');
  expect(existsSync(folder)).toBe(false);
});

it('uses the one that is installed, and says so when neither is', async () => {
  expect((await setup(undefined, { installed: () => ['codex'] }).review({ op: 'state' })).plan).toEqual({ agent: 'codex', sessions: 2 });
  const { review, run } = setup(undefined, { installed: () => [] });
  expect(await review({ op: 'state' })).toEqual({ running: false });
  expect((await review({ op: 'run' })).error).toMatch(/Claude Code or Codex/);
  expect(run).not.toHaveBeenCalled();
});

it('does not try the other agent when the first one fails', async () => {
  const { review, run } = setup(vi.fn(async () => { throw new Error('Claude: usage limit reached'); }));
  const state = await review({ op: 'run' });
  expect(state).toMatchObject({ running: false, error: 'Claude: usage limit reached' });
  expect(state.review).toBeUndefined();
  expect(run).toHaveBeenCalledTimes(1);
});

it('reads an answer in a code fence, and refuses one in the wrong shape', async () => {
  expect((await setup(vi.fn(async () => 'Here you go:\n```json\n' + answer + '\n```\nHope it helps.')).review({ op: 'run' })).review?.improve).toHaveLength(1);
  for (const bad of ['no', JSON.stringify({ strengths: [point()] }), JSON.stringify({ strengths: [point('x'.repeat(161))], improve: [point()] }), JSON.stringify({ strengths: [], improve: [point()] })]) {
    rmSync(join(dir, 'builder-review.json'), { force: true });
    const state = await setup(vi.fn(async () => bad)).review({ op: 'run' });
    expect(state.review, bad.slice(0, 40)).toBeUndefined();
    expect(state.error).toMatch(/could not be read/);
  }
});

it('names the project and date of a session, not the number it had in the prompt', async () => {
  const day = (d: number) => new Date(2026, 11, d, 12).getTime();
  // The busiest comes first. The second has nothing to read, so it takes no number.
  const sources = [source(11, { project: 'acme', prompts: 9, last: day(21) }), source(12, { prompts: 8 }), source(13, { project: 'web-shop', prompts: 7, last: day(4) }), source(14, { project: '', prompts: 6, last: day(2) })];
  for (const s of sources) rows(s.file, s.prompts === 8 ? [] : [ask('prompt')]);
  const read = async (moment: string) => {
    const point = { title: 'Checks', line: 'Checks each piece.', moment };
    const { review } = setup(vi.fn(async () => JSON.stringify({ strengths: [point], improve: [point] })), { sources: async () => sources });
    await review({ op: 'run' });
    // As it was saved, not only as it was answered.
    return (await setup().review({ op: 'state' })).review?.improve[0]?.moment;
  };
  expect(await read('Session 2: asked for 2 tests.')).toBe('web-shop (Dec 4): asked for 2 tests.');
  expect(await read('In Session 1, 5 files were left alone.')).toBe('In acme (Dec 21), 5 files were left alone.');
  expect(await read('Changed course in sessions 1 and 2.')).toBe('Changed course in acme (Dec 21) and web-shop (Dec 4).');
  expect(await read('Session 3 began well.')).toBe('Session (Dec 2) began well.');
  expect(await read('Session 9 is not one of them.')).toBe('Session 9 is not one of them.');
  // Longer than what was answered, and still there after a new start.
  sources[0] = { ...sources[0]!, project: 'long-name-'.repeat(20) };
  expect(await read('Session 1. '.repeat(20))).toContain('long-name-');
});

it('runs once when pressed twice, and keeps the review for later', async () => {
  let finish = (_: string) => {};
  const { review, run } = setup(vi.fn(() => new Promise<string>(resolve => { finish = resolve; })));
  const first = review({ op: 'run' });
  await vi.waitFor(() => expect(run).toHaveBeenCalled());
  const second = review({ op: 'run' });
  expect((await review({ op: 'state' })).running).toBe(true);
  finish(answer);
  expect((await first).review).toEqual((await second).review);
  expect(run).toHaveBeenCalledTimes(1);
  // A new start of the app finds it again.
  expect((await setup().review({ op: 'state' })).review?.strengths).toEqual([point()]);
});

it('stops without an error, and leaves an earlier review alone', async () => {
  const { review } = setup();
  await review({ op: 'run' });
  const slow = setup(vi.fn((...args: unknown[]) => new Promise<string>((_, fail) => (args[3] as AbortSignal).addEventListener('abort', () => fail(new Error('Cancelled.'))))));
  const running = slow.review({ op: 'run' });
  await vi.waitFor(() => expect(slow.run).toHaveBeenCalled());
  const stopped = slow.review({ op: 'stop' });
  // Already now, without waiting: the app stops it this way when it quits.
  expect((slow.run.mock.calls[0]![3] as AbortSignal).aborted).toBe(true);
  await stopped;
  const state = await running;
  expect(state).toMatchObject({ running: false, review: { agent: 'claude' } });
  expect(state.error).toBeUndefined();
});

it('keeps the review readable by its owner only, and deletes it', async () => {
  const { review } = setup();
  await review({ op: 'run' });
  const file = join(dir, 'builder-review.json');
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, 'utf8')).not.toContain('claude prompt');
  expect((await review({ op: 'delete' })).review).toBeUndefined();
  expect(existsSync(file)).toBe(false);
});

it('flags keys, addresses and project names in a line', async () => {
  const names = ['acme-portal', 'web', 'northwindtraders', 'IBM', '', 'go'];
  const { review } = setup(undefined, { sources: async () => names.map((project, n) => source(n, { project })) });
  const problems = async (line: string) => (await review({ op: 'check', line })).problems;
  for (const line of ['Rebuilt the Acme Portal login', 'Runs acme_portal every day', 'Rebuilt AcmePortal', 'Did the IBM build', 'Works for Northwind Traders', 'Good at web work',
    'Put acme.com online']) expect(await problems(line), line).toEqual(['project']);
  for (const line of ['Mail me at a@b.co', 'Uses sk-abcdefghijklmnop1234', 'Works in /Users/jane/clients/x', 'Keeps notes in ~/clients/x']) expect(await problems(line), line).toContain('private');
  for (const line of ['See https://acme.co/x', 'See www.acme.co']) expect(await problems(line), line).toEqual(['private', 'project']);
  for (const line of ['Checks each piece.', 'Ready to go and/or wait.', 'Likes webs of small steps, e.g. Node.js ones.', 'Treats CI/CD as part of the job.']) expect(await problems(line), line).toEqual([]);
});

it('refuses unknown actions', async () => {
  const { review } = setup();
  for (const bad of [null, {}, { op: 'publish' }, { op: 'check' }, { op: 'run', file: '/etc/passwd' }]) await expect(review(bad)).rejects.toThrow();
});

it('asks what they are like to build with, and keeps it when the answer has it', async () => {
  const { run, review } = setup(vi.fn(async () => JSON.stringify({ ...JSON.parse(answer), personality: [point('Stays calm when a build breaks.')] })));
  expect((await review({ op: 'run' })).review?.personality).toEqual([point('Stays calm when a build breaks.')]);
  expect(String((run.mock.calls as unknown[][])[0]![2] ?? '') + String((run.mock.calls as unknown[][])[0]![1])).toMatch(/Never guess at health/);
});
