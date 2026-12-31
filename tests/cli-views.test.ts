import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getTheme, maskSecrets, sliceAnsi, stripAnsi, THEME_LIST, visibleWidth } from '../bin/tui/themes.mjs';
import { drawTerrain, placeOf, projectHills } from '../bin/tui/terrain.mjs';
import { activityRidge, changePatch, parseDiff, pickedLines, reviewNotesPrompt, skyline, timelineSteps } from '../bin/tui/views.mjs';
import { applyChange, openSnapshots, pickRacers } from '../bin/tui/engine.mjs';
import { renderMarkdownLines } from '../bin/tui/markdown.mjs';
import { renderScreen } from '../bin/tui/render.mjs';
import { createFastInitialState, parseInputChunk } from '../bin/tui/app.mjs';

vi.hoisted(() => {
  const { mkdtempSync } = process.getBuiltinModule('node:fs');
  process.env.HOME = mkdtempSync(`${process.getBuiltinModule('node:os').tmpdir()}/skimpcode-views-`);
});

const theme = getTheme('blueprint');
const DIFF = `diff --git a/src/a.js b/src/a.js
index 111..222 100644
--- a/src/a.js
+++ b/src/a.js
@@ -1,3 +1,4 @@ function top() {
 const one = 1;
-const two = 2;
+const two = 22;
+const three = 3;
 done();
@@ -20,2 +21,1 @@
 keep();
--- removed comment
diff --git a/old name.txt b/old name.txt
deleted file mode 100644
--- a/old name.txt
+++ /dev/null
@@ -1 +0,0 @@
-gone
\\ No newline at end of file
--- /dev/null
+++ b/new.md
+# New
+++ not a header
`;

const fresh = (patch = {}) => Object.assign(createFastInitialState({ cwd: process.cwd(), theme: 'blueprint' }), patch);
const text = (state: object, cols = 150, rows = 44) => {
  const frame = renderScreen(state, cols, rows);
  expect(frame.lines).toHaveLength(rows);
  for (const line of frame.lines) expect(visibleWidth(line)).toBe(cols);
  return frame.lines.map(stripAnsi).join('\n');
};

describe('the project map', () => {
  const files = [...Array(30).fill(0).map((_, i) => `src/f${i}.js`), 'tests/a.js', 'tests/b.js', '.github/ci.yml', 'README.md'];

  it('makes a hill of each folder, biggest first, and knows which have changes', () => {
    expect(projectHills(files, [{ path: 'tests/a.js' }, { path: 'README.md' }])).toEqual([
      { name: 'src', files: 30, changed: 0 },
      { name: 'tests', files: 2, changed: 1 },
    ]);
  });

  it('keeps a small folder on the map while it is being changed', () => {
    const many = Array.from({ length: 12 }, (_, i) => Array.from({ length: 20 }, (_, n) => `d${i}/${n}`)).flat();
    const names = (changes: { path: string }[]) => projectHills([...many, 'bin/a'], changes).map((h) => h.name);
    expect(names([])).not.toContain('bin');
    expect(names([{ path: 'bin/a' }])).toContain('bin');
    expect(names([{ path: 'bin/a' }])).toHaveLength(8);
  });

  it('draws any slice of a row at its exact width, fast enough to animate', () => {
    const start = performance.now();
    for (let i = 0; i < 10; i += 1) {
      const map = drawTerrain({ cols: 200, rows: 56, hills: projectHills(files, []), clock: i * 80, theme });
      for (let row = 0; row < 56; row += 1) expect(visibleWidth(map.span(row, 0, 200))).toBe(200);
      expect(visibleWidth(map.span(3, 17, 40))).toBe(23);
    }
    expect((performance.now() - start) / 10).toBeLessThan(40);
  });

  it('lights the hills from one side, and leaves the ground by the message box dark', () => {
    const keepOut = { left: 60, right: 140, top: 15, bottom: 41 };
    const map = drawTerrain({ cols: 200, rows: 56, hills: projectHills(files, []), keepOut, theme });
    const grounds = (row: number, from: number, to: number) => new Set(map.span(row, from, to).match(/\x1b\[48;2;[\d;]+m/g));
    const all = new Set(Array.from({ length: 56 }, (_, row) => [...grounds(row, 0, 200)]).flat());
    expect(all.size).toBeGreaterThan(5);
    expect(grounds(28, 59, 60).size).toBe(1);
  });

  it('is on the start screen, with the folders named, and never covers the message box', () => {
    const state = fresh({ hydrated: true, fileIndex: files, availability: { auto: true, claude: true } });
    const home = text(state);
    expect(home).toMatch(/[\u2801-\u28ff]/);
    expect(home).toContain('src');
    expect(home).toContain('What do you want to build or fix?');
    expect(renderScreen(state, 150, 44).zones.some((z) => z.action === 'folder:src')).toBe(true);
    for (const [cols, rows] of [[24, 10], [60, 16], [90, 30], [260, 80]]) text(state, cols, rows);
  });
});

describe('the review screen', () => {
  it('reads files, line numbers and changed words, and keeps a patch for each change', () => {
    const files = parseDiff(DIFF);
    expect(files.map((f) => [f.path, f.added, f.removed, f.isNew])).toEqual([
      ['src/a.js', 2, 2, false],
      ['old name.txt', 0, 1, false],
      ['new.md', 2, 0, true],
    ]);
    const [first, second] = files[0]!.hunks;
    expect(first!.lines.map((l) => [l.type, l.oldNo, l.newNo, l.text])).toEqual([
      ['ctx', 1, 1, 'const one = 1;'],
      ['del', 2, null, 'const two = 2;'],
      ['add', null, 2, 'const two = 22;'],
      ['add', null, 3, 'const three = 3;'],
      ['ctx', 3, 4, 'done();'],
    ]);
    expect('const two = 22;'.slice(...first!.lines[2]!.mark!)).toBe('2');
    expect(second!.lines.at(-1)).toMatchObject({ type: 'del', oldNo: 21, text: '-- removed comment' });
    expect(changePatch(files[0]!, 1)).toBe('--- a/src/a.js\n+++ b/src/a.js\n@@ -20,2 +21,1 @@\n keep();\n--- removed comment\n');
    expect(changePatch(files[1]!, 0)).toContain('\\ No newline at end of file\n');
    expect(changePatch(files[2]!, 0)).toBe('');
    expect(files[2]!.hunks[0]!.lines.map((l) => l.text)).toEqual(['# New', '++ not a header']);
  });

  it('takes the run of changed lines around the one pointed at, all of it on a heading, and nothing elsewhere', () => {
    const [file] = parseDiff(DIFF);
    const range = (line: number, anchor?: number) => {
      const found = pickedLines(file!, line, anchor);
      return found && [found.hunk, found.first, found.last];
    };
    expect(range(0)).toEqual([0, 1, 5]);
    expect(range(1)).toBeNull();
    expect(range(3)).toEqual([0, 2, 4]);
    expect(range(4, 4)).toEqual([0, 2, 4]);
    expect(range(3, 2)).toEqual([0, 2, 3]);
    expect(range(8)).toEqual([1, 8, 8]);
  });

  it('undoes only the lines it is given, from a subfolder too, and puts them back', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'skimp-undo-'));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', '-c', 'diff.noprefix=true', ...args], { cwd: repo, encoding: 'utf8' });
    mkdirSync(join(repo, 'sub'));
    const file = join(repo, 'sub/a.txt');
    writeFileSync(file, 'one\ntwo\nthree\nfour\nlast');
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'init');
    const changed = 'ONE\ntwo\nTHREE\nextra\nfour\nLAST';
    writeFileSync(file, changed);
    const [a] = parseDiff(execFileSync('git', ['diff', '--relative'], { cwd: join(repo, 'sub'), encoding: 'utf8' }));
    const lines = a!.hunks[0]!.lines;
    const middle = changePatch(a!, 0, (_, i) => /three|extra/i.test(lines[i]!.text));
    expect(await applyChange(join(repo, 'sub'), middle, { undo: true })).toMatchObject({ ok: true });
    expect(readFileSync(file, 'utf8')).toBe('ONE\ntwo\nthree\nfour\nLAST');
    expect(await applyChange(join(repo, 'sub'), middle)).toMatchObject({ ok: true });
    expect(readFileSync(file, 'utf8')).toBe(changed);
    expect(await applyChange(join(repo, 'sub'), changePatch(a!, 0), { undo: true })).toMatchObject({ ok: true });
    expect(readFileSync(file, 'utf8')).toBe('one\ntwo\nthree\nfour\nlast');
    // It no longer fits, so nothing happens.
    expect(await applyChange(join(repo, 'sub'), middle, { undo: true })).toMatchObject({ ok: false });
    expect(readFileSync(file, 'utf8')).toBe('one\ntwo\nthree\nfour\nlast');
  });

  it('turns notes into one message that names each place', () => {
    const prompt = reviewNotesPrompt([{ path: 'src/a.js', from: 2, to: 3, code: 'const two = 22;', text: 'Name this.' }]);
    expect(prompt).toContain('src/a.js:2-3');
    expect(prompt).toContain('const two = 22;');
    expect(prompt).toContain('Name this.');
  });

  it('draws files, both line numbers, notes and the box a note is typed in, at any size', () => {
    const view = { kind: 'changes', files: parseDiff(DIFF), file: 0, line: 3, anchor: 3, top: 0, notes: [{ path: 'src/a.js', file: 0, row: 2, from: 2, to: 2, code: '', text: 'Name this.' }], draft: 'too' };
    const state = fresh({ view });
    const shown = text(state);
    expect(shown).toContain('+const two = 22;');
    expect(shown).toContain('old name.txt');
    expect(shown).toContain('Name this.');
    expect(shown).toContain('too');
    for (const [cols, rows] of [[24, 10], [60, 16], [260, 80]]) text(state, cols, rows);
    text(fresh({ view: { ...view, files: [], notes: [], draft: null } }));
  });
});

describe('the race', () => {
  const choices = [
    { provider: 'auto', model: 'smart', label: 'Auto' },
    { provider: 'codex', model: '', label: 'Codex' },
    { provider: 'claude', model: 'sonnet', label: 'Sonnet' },
    { provider: 'claude', model: 'opus', label: 'Opus' },
    { provider: 'openai', model: 'gpt', label: 'OpenAI' },
    { provider: 'ollama', model: 'a', label: 'a' },
    { provider: 'ollama', model: 'b', label: 'b' },
  ];
  const names = (lanes: { provider: string; model: string }[]) => lanes.map((l) => `${l.provider}/${l.model}`);

  it('takes plans and local models, and a paid key only when it is the model in use', () => {
    const availability = { auto: true, codex: true, claude: true, openai: true, ollama: true };
    expect(names(pickRacers({ provider: 'auto', model: 'smart' }, { choices, availability }))).toEqual(['codex/', 'claude/sonnet', 'ollama/a']);
    expect(names(pickRacers({ provider: 'openai', model: 'gpt' }, { choices, availability }))).toEqual(['openai/gpt', 'codex/', 'claude/sonnet']);
    expect(names(pickRacers({ provider: 'claude', model: 'opus' }, { choices, availability }))).toEqual(['claude/opus', 'codex/', 'ollama/a']);
    expect(names(pickRacers({ provider: 'auto', model: 'smart' }, { choices, availability, limited: new Set(['codex']) }))).toEqual(['claude/sonnet', 'ollama/a', 'ollama/b']);
  });

  it('draws one column for each agent, at any size', () => {
    const lane = (provider: string, content: string, place = 0) => ({ provider, model: '', place, top: null, activity: [0], msg: { role: 'assistant', provider, model: '', content, tools: [], streaming: !place, startedAt: Date.now(), elapsedMs: 1200 } });
    const view = { kind: 'race', question: 'Why is it slow?', focus: 1, lanes: [lane('codex', 'The loop.', 1), lane('claude', 'The disk.')] };
    const shown = text(fresh({ view }));
    expect(shown).toContain('Why is it slow?');
    expect(shown.split('\n').some((l) => l.includes('Codex') && l.includes('Claude Code'))).toBe(true);
    expect(shown).toContain('Use this answer');
    for (const [cols, rows] of [[24, 10], [60, 16], [260, 80]]) text(fresh({ view }), cols, rows);
  });
});

describe('tables in replies', () => {
  const draw = (markdown: string, width = 80) => {
    const lines = renderMarkdownLines(markdown, width, theme, theme.bg);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    return lines.map((line) => stripAnsi(line).trimEnd());
  };
  const bars = (lines: string[]) => lines.map((line) => (line.match(/[█▏▎▍▌▋▊▉]/g) || []).length);

  it('lines columns up and draws a bar next to each amount, from zero', () => {
    const lines = draw('| Parser | Time |\n|---|---:|\n| `acorn` | 40 ms |\n| **swc** | 10 ms |\n| oxc | 0 ms |\n\nDone.');
    expect(lines.join('\n')).not.toMatch(/\||---|\*\*|`/);
    const [head, rule, ...rows] = lines;
    expect(head).toMatch(/^Parser +Time/);
    expect(rule).toMatch(/^─+$/);
    expect(rows[0]!.indexOf('ms')).toBe(rows[1]!.indexOf('ms'));
    const [acorn, swc, oxc] = bars(rows);
    expect(acorn).toBe(4 * swc!);
    expect(oxc).toBe(0);
    expect(lines.at(-1)).toBe('Done.');
  });

  it('draws no bars where a length would mean nothing', () => {
    const table = (head: string, cells: string[]) => bars(draw(`| Name | ${head} |\n|---|---|\n${cells.map((c, i) => `| n${i} | ${c} |`).join('\n')}`)).every((n) => n === 0);
    expect(table('Line', ['12', '480'])).toBe(true); // a place, not an amount
    expect(table('Time', ['900 ms', '2 s'])).toBe(true); // different units
    expect(table('Change', ['-4', '8'])).toBe(true);
    expect(table('Notes', ['fast', '12'])).toBe(true);
    expect(table('Try', ['1', '2', '3'])).toBe(true); // just counting
    expect(table('Files', ['7', '7'])).toBe(true);
  });

  it('wraps wide cells, keeps escaped pipes, and leaves ordinary text with a pipe alone', () => {
    const long = 'word '.repeat(30).trim();
    const lines = draw(`| A | B |\n|---|---|\n| ${long} | x \\| y |`, 40);
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.join(' ')).toContain('x | y');
    expect(lines.join(' ').match(/word/g)).toHaveLength(30);
    expect(draw('a | b')).toEqual(['a | b']);
    expect(draw('| a | b |')).toEqual(['| a | b |']); // the rest has not arrived yet
    draw(`|${' a |'.repeat(30)}\n|${'---|'.repeat(30)}\n|${' b |'.repeat(30)}`, 24);
  });
});

describe('undo for a whole turn', () => {
  const setUp = () => {
    const repo = mkdtempSync(join(tmpdir(), 'skimp-undo-'));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { cwd: repo, encoding: 'utf8' });
    git('init', '-q');
    writeFileSync(join(repo, '.gitignore'), 'build/\n');
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n');
    writeFileSync(join(repo, 'old.txt'), 'old\n');
    git('add', '.');
    git('commit', '-qm', 'init');
    const read = (name: string) => readFileSync(join(repo, name));
    const write = (name: string, data: string | Buffer) => writeFileSync(join(repo, name), data);
    return { repo, git, read, write };
  };

  it('puts back edits, new, deleted and binary files, keeps what was there before, and can go forward again', async () => {
    const { repo, git, read, write } = setUp();
    const picture = Buffer.from([0, 255, 1, 254, 10, 13, 0]);
    write('a.txt', String(read('a.txt')).replace('one', 'mine')); // not committed, and not the agent's
    write('draft.txt', 'my draft\n');
    write('pic.bin', picture);
    const before = git('status', '--porcelain');
    const objects = git('count-objects');
    const snapshots = openSnapshots(repo);
    const start = await snapshots.take();
    write('a.txt', String(read('a.txt')).replace('eight', 'agent'));
    write('new file.txt', 'new\n');
    write('pic.bin', Buffer.from([9, 0, 9]));
    rmSync(join(repo, 'old.txt'));
    const turn = await snapshots.since(start);
    expect(turn.files.sort()).toEqual(['a.txt', 'new file.txt', 'old.txt', 'pic.bin']);
    expect(git('count-objects')).toBe(objects); // nothing is added to the person's repository

    expect(await turn.undo()).toEqual({ ok: true, error: '' });
    expect(git('status', '--porcelain')).toBe(before);
    expect(read('pic.bin').equals(picture)).toBe(true);
    expect(String(read('a.txt'))).toMatch(/^mine\n[^]*eight\n$/);
    expect((await turn.redo()).ok).toBe(true);
    expect(existsSync(join(repo, 'old.txt'))).toBe(false);
    expect(String(read('new file.txt'))).toBe('new\n');
    snapshots.close();
  });

  it('keeps later edits elsewhere, and changes nothing at all when one of them is in the way', async () => {
    const { repo, read, write } = setUp();
    const snapshots = openSnapshots(repo);
    const start = await snapshots.take();
    write('a.txt', String(read('a.txt')).replace('eight', 'agent'));
    write('old.txt', 'agent\n');
    const turn = await snapshots.since(start);
    write('a.txt', String(read('a.txt')).replace('one', 'later'));
    expect((await turn.undo()).ok).toBe(true);
    expect(String(read('a.txt'))).toMatch(/^later\n[^]*eight\n$/);
    await turn.redo();
    write('old.txt', 'later too\n');
    const kept = String(read('a.txt'));
    expect((await turn.undo()).ok).toBe(false);
    expect(String(read('a.txt'))).toBe(kept);
    snapshots.close();
  });

  it('sees an edit of the same length made in the same second as a commit', async () => {
    const { repo, git, read, write } = setUp();
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await wait(1010 - (Date.now() % 1000));
    write('old.txt', 'abc\n');
    git('add', '.');
    git('commit', '-qm', 'second');
    write('old.txt', 'xyz\n'); // the person's own
    await wait(1100);
    const snapshots = openSnapshots(repo);
    const start = await snapshots.take();
    write('old.txt', 'agent\n');
    await (await snapshots.since(start)).undo();
    expect(String(read('old.txt'))).toBe('xyz\n');
    snapshots.close();
  });

  it('says there is nothing to put back when no file changed, or outside git', async () => {
    const { repo } = setUp();
    const snapshots = openSnapshots(repo);
    expect(await snapshots.since(await snapshots.take())).toBeNull();
    snapshots.close();
    const plain = openSnapshots(mkdtempSync(join(tmpdir(), 'skimp-plain-')));
    expect(await plain.take()).toBeNull();
    expect(await plain.since(null)).toBeNull();
    plain.close();
  });
});

describe('the timeline', () => {
  const msg = {
    role: 'assistant', content: 'ok', startedAt: 1000, elapsedMs: 9000,
    tools: [
      { id: '1', name: 'Read', target: 'a.js', done: true, ok: true, startedAt: 2000, endedAt: 2500 },
      { id: '2', name: 'Bash', target: 'npm test', done: true, ok: false, startedAt: 3000, endedAt: 8000 },
    ],
  };

  it('fills the time between steps with the model itself', () => {
    expect(timelineSteps(msg).map((s) => [s.kind, s.start, s.end])).toEqual([
      ['model', 0, 1000], ['tool', 1000, 1500], ['model', 1500, 2000], ['tool', 2000, 7000], ['model', 7000, 9000],
    ]);
    expect(timelineSteps({ ...msg, tools: [{ id: '1', name: 'Read', done: true }] })).toBeNull();
  });

  it('draws at any size and says which step was slowest', () => {
    const state = fresh({ view: { kind: 'timeline', msg, top: 0 } });
    expect(text(state)).toContain('npm test');
    expect(text(state)).toMatch(/slowest/i);
    for (const [cols, rows] of [[24, 10], [60, 16], [260, 80]]) text(state, cols, rows);
  });
});

describe('light and motion', () => {
  const files = [...Array(30).fill(0).map((_, i) => `src/f${i}.js`), ...Array(9).fill(0).map((_, i) => `tests/t${i}.js`), 'README.md'];
  const colors = (line: string, layer: 38 | 48) => [...line.matchAll(new RegExp(`\\x1b\\[${layer};2;(\\d+);(\\d+);(\\d+)m`, 'g'))].map((m) => m.slice(1).map(Number));
  const isWarm = ([r, , b]: number[]) => r! > b! + 20;
  const chat = (content: string, patch = {}, msg = {}) => {
    const state = fresh({ hydrated: true, fileIndex: files, ...patch });
    state.session.messages = [{ role: 'user', content: 'Hi' }, { role: 'assistant', provider: 'claude', model: '', content, tools: [], thinking: '', startedAt: Date.now() - 2000, elapsedMs: 2000, ...msg }];
    return state;
  };
  const has = (screen: string) => /[\u2801-\u28ff]{3}/.test(screen);

  it('finds the folder a step is about, in a path or a command', () => {
    expect(placeOf('src/f1.js', files)).toEqual({ folder: 'src', file: 'f1.js' });
    expect(placeOf('./src/deep/f1.js', files)).toEqual({ folder: 'src', file: 'f1.js' });
    expect(placeOf('npx vitest run "tests/t1.js"', files)).toEqual({ folder: 'tests', file: 't1.js' });
    expect(placeOf('ls src/', files)).toEqual({ folder: 'src', file: '' });
    for (const other of ['npm test', '/etc/passwd', 'lib/src/a.js', 'README.md', '', undefined]) expect(placeOf(other, files)).toBeNull();
  });

  it('glows orange where the agent is working, and nowhere else', () => {
    const ground = (heat: object) => {
      const map = drawTerrain({ cols: 120, rows: 24, hills: projectHills(files, []), heat, horizon: 0, theme });
      return Array.from({ length: 24 }, (_, row) => colors(map.span(row, 0, 120), 48)).flat();
    };
    expect(ground({}).some(isWarm)).toBe(false);
    expect(ground({ src: 1 }).filter(isWarm).length).toBeGreaterThan(20);
    expect(ground({ src: 1 }).some((c) => !isWarm(c))).toBe(true);
  });

  it('carries the map on under a short chat, never behind words, and into the side panel when the chat is long', () => {
    const working = { folder: 'src', file: 'f1.js' };
    const short = text(chat('Done.', { working, heat: { src: 1 } }));
    expect(has(short)).toBe(true);
    expect(short).toMatch(/src +f1\.js/);
    for (const line of short.split('\n').slice(0, short.split('\n').findIndex((l) => l.includes('Done.')) + 1)) expect(has(line)).toBe(false);

    const long = text(chat('A line of text.\n\n'.repeat(60), { working, heat: { src: 1 }, sidebarOpen: true }));
    expect(long).toMatch(/src +f1\.js/);
    for (const line of long.split('\n')) expect(has(line.slice(0, 100))).toBe(false);
    expect(has(text(chat('A line of text.\n\n'.repeat(60)), 90, 30))).toBe(false);
    for (const [cols, rows] of [[24, 10], [60, 16], [104, 24], [260, 80]]) for (const words of ['Done.', 'A line of text.\n\n'.repeat(60)]) text(chat(words, { working, heat: { src: 0.5 } }), cols, rows);
  });

  it('draws words that just arrived brighter, and lets them settle', () => {
    const inks = (msg: object) => {
      const line = renderScreen(chat('one two three four five six seven eight nine ten eleven twelve', { motion: true }, msg), 150, 44).lines.find((l) => stripAnsi(l).includes('eleven'))!;
      return new Set(colors(line, 38).map(String)).size;
    };
    expect(inks({ streaming: true })).toBeGreaterThan(inks({}) + 3);

    // In a code box the newest word glows, not the box around it.
    const box = (msg: object) => renderScreen(chat('```js\nconst wait = 1;\nfor', { motion: true }, msg), 150, 44).lines;
    const [now, after] = [box({ streaming: true }), box({})];
    const at = now.findIndex((l) => /\bfor\b/.test(stripAnsi(l)));
    expect(now[at]).not.toBe(after[at]);
    expect(now[at + 1]).toBe(after[at + 1]);
  });

  it('opens a screen with a line of light that changes no words and leaves nothing behind', () => {
    const draw = (enter?: object) => renderScreen(chat('Done.', { enter, motion: true, clock: 0 }), 120, 30).lines;
    const after = draw();
    const during = draw({ at: Date.now() - 60, menu: false });
    expect(during.map(stripAnsi)).toEqual(after.map(stripAnsi));
    expect(during).not.toEqual(after);
    expect(draw({ at: Date.now() - 5000, menu: false })).toEqual(after);
  });

  it('draws activity as tall as asked, with the busiest moment at the top', () => {
    const rows = skyline([0, 0, 3000, 0], 10, 3);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect([...row]).toHaveLength(10);
    expect(rows[0]!.trim()).not.toBe('');
    expect(skyline([0, 0], 10, 3)[0]!.trim()).toBe('');
  });

  it('draws every agent in a race on one time line, so the first to finish stops first', () => {
    const lane = (samples: number, place: number) => ({ place, top: null, activity: Array(samples).fill(200), msg: { role: 'assistant', provider: 'claude', model: '', content: 'Hi.', tools: [], thinking: '', streaming: !place } });
    const graphs = (cols: number, rows: number, line: number, ...samples: number[]) => {
      const view = { kind: 'race', question: 'Why?', focus: 0, lanes: samples.map((n, i) => lane(n, i ? 0 : 1)) };
      const shown = text(fresh({ view }), cols, rows).split('\n')[line]!;
      return [shown.slice(0, cols / 2 - 1), shown.slice(cols / 2 + 1)].map((half) => half.match(/[\u2801-\u28ff]+/)?.[0].length ?? 0);
    };
    for (const [cols, rows, line] of [[120, 40, 4], [120, 16, 1]] as const) {
      const [first, second] = graphs(cols, rows, line, 100, 200);
      expect(second).toBeGreaterThan(30);
      expect(Math.abs(first! - second! / 2)).toBeLessThanOrEqual(1);
      expect(graphs(cols, rows, line, 2000, 4000)).toEqual([first, second]); // a long race still starts at the left
    }
  });

  it('gives a long change a strip to see and click where the edits are', () => {
    const diff = `diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,100 +1,101 @@\n${' same\n'.repeat(50)}+here\n${' same\n'.repeat(50)}`;
    const view = { kind: 'changes', files: parseDiff(diff), file: 0, line: 0, anchor: 0, top: 0, notes: [], undone: [], draft: null };
    const { zones, lines } = renderScreen(fresh({ view }), 120, 30);
    for (const line of lines) expect(visibleWidth(line)).toBe(120);
    const strip = zones.filter((z) => z.from === 120 && z.action.startsWith('vgo:'));
    expect(strip.length).toBeGreaterThan(20);
    expect(Number(strip.at(-1)!.action.slice(4))).toBeGreaterThan(90);
    expect(strip.every((z, i) => !i || Number(z.action.slice(4)) >= Number(strip[i - 1]!.action.slice(4)))).toBe(true);
    // The added line shows in green there, dim while it is out of view and bright once it is in view.
    const mark = (top: number) => colors(renderScreen(fresh({ view: { ...view, top, follow: false } }), 120, 30).lines.find((l) => stripAnsi(l).endsWith('▐'))!, 38).at(-1)!;
    const [away, near] = [mark(0), mark(45)];
    for (const [r, g, b] of [away, near]) expect(g).toBeGreaterThan(Math.max(r!, b!));
    expect(near[1]).toBeGreaterThan(away[1]! + 40);
  });

  it('plays the timeline in from the start, with a color for each kind of step', () => {
    const msg = { provider: 'claude', startedAt: 1000, elapsedMs: 9000, tools: [
      { id: '1', name: 'Read', target: 'a', startedAt: 1000, endedAt: 3000, done: true, ok: true },
      { id: '2', name: 'Edit', target: 'b', startedAt: 3000, endedAt: 6000, done: true, ok: true },
      { id: '3', name: 'Bash', target: 'c', startedAt: 6000, endedAt: 10000, done: true, ok: true },
    ] };
    const draw = (openedAt?: number) => renderScreen(fresh({ view: { kind: 'timeline', msg, top: 0, openedAt } }), 120, 30).lines;
    const bars = (lines: string[]) => lines.map(stripAnsi).join('').match(/█/g)!.length;
    expect(bars(draw(Date.now() - 150))).toBeLessThan(bars(draw()) * 0.8);
    expect(draw(Date.now() - 5000)).toEqual(draw());
    const barColor = (name: string) => String(colors(draw().find((l) => new RegExp(`^ +${name} `).test(stripAnsi(l)))!.split('█')[0]!, 38).at(-1));
    expect(new Set(['Read', 'Edit', 'Run'].map(barColor)).size).toBe(3);
  });
});

describe('small windows', () => {
  it('never cuts a key hint or a sentence in half', () => {
    const lane = (id: string) => ({ place: 1, top: null, activity: [0], msg: { role: 'assistant', provider: id, model: '', content: 'Hi.', tools: [], thinking: '' } });
    const view = { kind: 'race', question: 'Why?', focus: 0, lanes: [lane('codex'), lane('claude'), lane('ollama')] };
    const hints = (cols: number) => text(fresh({ view }), cols, 20).split('\n').at(-2)!.trim();
    for (const cols of [40, 50, 66, 80, 110, 150]) {
      const parts = hints(cols).split(/ {3,}/);
      for (const part of parts) expect(['1-3 use that answer', '←→ agent', '←→ 1 more agent', '←→ 2 more agents', '↑↓ scroll', 'esc close', 'Everyone can read your files here. Nobody can change them.']).toContain(part);
    }
    expect(hints(80)).toContain('1 more agent');
    expect(hints(150)).toContain('Nobody can change them.');

    const msg = { provider: 'claude', startedAt: 1000, elapsedMs: 9000, tools: [{ id: '1', name: 'Bash', target: 'npm test -- client', startedAt: 3000, endedAt: 9000, done: true, ok: true }] };
    const summary = (cols: number) => text(fresh({ view: { kind: 'timeline', msg, top: 0 } }), cols, 16).split('\n')[2]!.trim();
    expect(summary(100)).toBe('The model took 3.0s (33%). Slowest step: Run npm test -- client, 6.0s.');
    expect(summary(50)).toBe('Slowest step: Run npm test -- client, 6.0s.');
    expect(summary(30)).toMatch(/…$/);

    const home = text(fresh({ hydrated: true, fileIndex: [], availability: { auto: true, claude: true } }), 50, 30);
    expect(home.replace(/\s+/g, ' ')).toContain('It edits the code in this folder.');
    expect(home.replace(/\s+/g, ' ')).toContain('@ to add a file');
  });
});

describe('small things', () => {
  it('shows keys as dots of the same width, and leaves ordinary code alone', () => {
    const key = `sk-proj-${'a1B2'.repeat(8)}`;
    const masked = maskSecrets(`key ${key} end`);
    expect(masked).not.toContain('a1B2a1B2');
    expect(masked).toMatch(/^key sk-p•+ end$/);
    expect(visibleWidth(masked)).toBe(`key ${key} end`.length);
    expect(maskSecrets('DB_PASSWORD=hunter2hunter2')).toBe(`DB_PASSWORD=${'•'.repeat(14)}`);
    for (const plain of ['const token = process.env.TOKEN;', 'skip-this-long-kebab-case-name-here', 'API_KEY=', 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0']) expect(maskSecrets(plain)).toBe(plain);
  });

  it('hides keys in the chat until told not to', () => {
    const key = `ghp_${'x9Y8'.repeat(9)}`;
    const state = fresh();
    state.session.messages = [{ role: 'shell', command: 'cat .env', content: `T ${key}`, ok: true, code: 0 }];
    expect(text(state)).not.toContain(key);
    state.showSecrets = true;
    expect(text(state)).toContain(key);
  });

  it('cuts a styled row by columns without losing its color', () => {
    const cut = sliceAnsi('\x1b[31mab\x1b[32mcdef\x1b[0m', 1, 4);
    expect(stripAnsi(cut)).toBe('bcd');
    expect(cut.startsWith('\x1b[31mb')).toBe(true);
    expect(stripAnsi(sliceAnsi('日本語', 0, 3))).toBe('日');
  });

  it('draws the last seconds of work as a line of exact width', () => {
    for (const samples of [[], [0, 0, 0], [1, 50, 3000]]) expect([...activityRidge(samples, 12)]).toHaveLength(12);
  });

  it('knows when the window is in front, and starts in Blueprint', () => {
    expect(parseInputChunk(Buffer.from('\x1b[I\x1b[O'))).toEqual([{ type: 'focus', on: true }, { type: 'focus', on: false }]);
    expect(createFastInitialState({ cwd: process.cwd() }).themeId).toBe('blueprint');
    expect(THEME_LIST.map((t) => t.id)).toEqual(expect.arrayContaining(['blueprint', 'onyx', 'skimp-obsidian']));
  });
});
