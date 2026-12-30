import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allowChecks } from '../electron/agent-checks';
import { listAgents } from '../electron/background-agents';
import { mineIdeas, notesIn, rankIdeas, redact } from '../electron/night-shift-ideas';
import { NightShift, nightCommand, parsePicks, resetTime, runNightAgent, type NightAgentRequest, type NightShiftOptions } from '../electron/night-shift';
import { detectSandboxBackend } from '../shared/command-sandbox.mjs';
import { nextClock, nightTrouble, normalizeNightSettings } from '../shared/night-shift';

// Only override free space in the two tests that exercise the refill cutoff.
const disk = vi.hoisted(() => ({ availableGiB: null as number | null }));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    statfsSync: (path: string) => disk.availableGiB === null
      ? fs.statfsSync(path)
      : { bsize: 4096, bavail: disk.availableGiB * 1024 ** 3 / 4096 },
  };
});
afterEach(() => { disk.availableGiB = null; });

let base: string;
beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'night-')); });
afterEach(() => rmSync(base, { recursive: true, force: true }));

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();
const project = () => {
  const dir = join(base, 'project');
  mkdirSync(dir);
  git(dir, 'init', '-q');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  return dir;
};
const note = (r: NightAgentRequest, name: string, text: string) => writeFileSync(join(r.dir, '.night', name), text);

function shift(o: Partial<NightShiftOptions> & { agent: (r: NightAgentRequest) => Awaited<ReturnType<NonNullable<NightShiftOptions['runAgent']>>> | Promise<never>; look?: (r: AutopilotRun) => { ok: boolean; text: string } }) {
  const run = vi.fn(async (r: AutopilotRun) => o.look?.(r) ?? { ok: true, text: 'PASS. It works.' });
  const night = new NightShift({
    stateDir: join(base, 'state'), outDir: join(base, 'nights'), projects: () => [],
    autopilot: { problem: () => null, run }, screen: () => 'idle', clearScreen: () => () => undefined, openUrl: async () => undefined,
    plan: async () => null, keepAwake: () => () => undefined, notify: () => undefined, onChange: () => undefined,
    providers: () => ['claude', 'codex'], runAgent: async (r) => o.agent(r), serve: async () => () => undefined, mine: async () => [], pollMs: 5,
    freeBytes: () => (disk.availableGiB === null ? Infinity : disk.availableGiB * 1024 ** 3),
    ...o,
  });
  return { night, run };
}

describe('ideas', () => {
  it('removes keys, passwords and addresses', () => {
    const out = redact('use sk-abcdefghijklmnop1234 and password: hunter22 for me@example.com at https://u:pw123@host/x');
    for (const secret of ['abcdefghijklmnop', 'hunter22', 'me@example.com', 'pw123']) expect(out).not.toContain(secret);
  });
  it('removes a key by its shape, whoever made it, and keeps commit ids and names', () => {
    const run = 'k7x2m9qa'.repeat(6);
    for (const key of [`csk-${run}`, `gsk_${run}`, `whsec_${run}`, run, 'a1b2c3d4'.repeat(4), 'A1B2C3D4'.repeat(8)]) expect(redact(`add it ${key} please`), key).not.toContain(key.slice(-24));
    const kept = `Fixed ${'a1b2c3d4'.repeat(5)} in src/workspace-product/v4/builder-review.tsx and docs/2026-12-24-builder-profile-design.md, workspaceRepositoryConnectionManager`;
    expect(redact(kept)).toBe(kept);
  });
  it('takes open items only, and not from code', () => {
    expect(notesIn('- [ ] write the importer tool\n- [x] already finished item\n```\n- [ ] inside a code block\n```\n## Next steps\n- ship the new billing page\n## Notes\n- just some remark here'))
      .toEqual(['write the importer tool', 'ship the new billing page']);
  });
  it('merges repeats, ranks them first, and drops finished and skipped ones', () => {
    const now = Date.now();
    const snip = (text: string) => ({ text, source: 's', at: now, weight: 1 });
    const all = [snip('a rust log viewer tool'), snip('export invoices to csv files'), snip('export invoices to csv files please'), snip('dark mode for settings page')];
    const ranked = rankIdeas(all, { now, done: ['dark mode settings page'] });
    expect(ranked.map((i) => [i.text, i.mentions])).toEqual([['export invoices to csv files', 2], ['a rust log viewer tool', 1]]);
    expect(rankIdeas(all, { now, skipped: [ranked[0]!.id] }).map((i) => i.text)).not.toContain(ranked[0]!.text);
  });
});

describe('ideas from TODO comments', () => {
  /** What the scanner offers for a repo with these files, with no sessions, notes or issues around it. */
  const todos = async (files: Record<string, string | readonly string[]>) => {
    const repo = join(base, 'scanned');
    mkdirSync(repo);
    git(repo, 'init', '-q');
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), typeof text === 'string' ? text : text.join('\n'));
    }
    git(repo, 'add', '-f', '.');
    git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'files');
    return (await mineIdeas({ home: join(base, 'home'), roots: [repo], notesDirs: [], issues: false })).map((s) => s.text);
  };
  /** For samples with code in front, which the scanner would otherwise list as TODOs of this file. */
  const marker = 'TODO';
  const own = 'export const a = 1;\n// TODO: retry the upload once\n';
  const found = 'retry the upload once (src/own.ts:2)';

  it('finds genuine ones, with their path and line', async () => {
    expect(await todos({
      'src/own.ts': own,
      'src/after.ts': `const url = 'https://example.com'; // ${marker}: read this from the settings`,
      'src/named.ts': ['/*', ' * TODO(sam): split this into two steps', ' */'],
      'tools/run.sh': ['#!/bin/sh', '# FIXME: quote the folder name here'],
    })).toEqual([
      'read this from the settings (src/after.ts:1)', 'split this into two steps (src/named.ts:2)', found, 'quote the folder name here (tools/run.sh:2)',
    ]);
  });
  it('skips vendored files such as the MediaPipe loader', async () => {
    const vendored = ['islx-commercial/ui/public/mediapipe/wasm/vision_wasm_internal.js', 'dist/app.js', 'pkg/dist/app.js', 'pkg/node_modules/x/index.js', 'third_party/x.c', 'src/generated/api.ts', 'src/api.generated.ts', 'web/app.bundle.js'];
    expect(await todos({
      ...Object.fromEntries(vendored.map((path) => [path, own])),
      'src/own.ts': own,
      'src/distance.ts': '// TODO: use kilometres as well',
      'wasm/lib.rs': '// TODO: grow the memory in steps',
    })).toEqual(['use kilometres as well (src/distance.ts:1)', found, 'grow the memory in steps (wasm/lib.rs:1)']);
  });
  it('is not fooled by its own source, or by prose, strings and keys that mention a marker', async () => {
    expect(await todos({
      'electron/night-shift-ideas.ts': readFileSync(join(import.meta.dirname, '../electron/night-shift-ideas.ts'), 'utf8'),
      'src/doc.ts': '/** Open checkboxes, `Idea:`/`TODO:` lines, and lists under headings such as "Next steps". */',
      'src/strings.ts': ['abort("TODO: Implement asyncify-free WaitAny");', "const sample = '// TODO: a line in a fixture';", "const labels = { TODO: 'Waiting for someone' };"],
      'src/own.ts': own,
    })).toEqual([found]);
  });
  it('skips generated and minified files with ordinary names', async () => {
    expect(await todos({
      'src/data.js': `// Generated by bake.mjs. Do not edit.\n${own}`,
      // Longer than the scanner's usual read, which keeps only the end of a file.
      'src/large.js': `// @generated\n${'x();\n'.repeat(500_000)}${own}`,
      'src/packed.js': `${'x();'.repeat(200)}/* ${marker}: drop this old workaround */`,
      'src/own.ts': own,
    })).toEqual([found]);
  });
  it('takes the first three from one file and still lists the others', async () => {
    expect(await todos({
      'src/noisy.ts': [1, 2, 3, 4, 5].map((n) => `// TODO: finish the noisy part ${n}`),
      'src/own.ts': own,
    })).toEqual([...[1, 2, 3].map((n) => `finish the noisy part ${n} (src/noisy.ts:${n})`), found]);
  });
  it('counts the limit per project after leaving prose out', async () => {
    expect(await todos({
      'src/a-prose.ts': Array.from({ length: 45 }, () => '// Lists every `TODO:` line that it can find'),
      'src/own.ts': own,
    })).toEqual([found]);
  });
});

describe('small rules', () => {
  it('reads when a limit resets', () => {
    const now = new Date(2026, 0, 5, 22, 0).getTime();
    expect(resetTime('Claude AI usage limit reached|1767700000', now)).toBe(1767700000_000);
    expect(resetTime("You've hit your usage limit. Try again in 2 hours 5 minutes.", now)).toBe(now + 125 * 60_000);
    expect(resetTime('something else went wrong', now)).toBeNull();
  });
  it('keeps only valid settings', () => {
    expect(normalizeNightSettings({ wake: '25:00', maxTasks: 99, notesDirs: ['rel', '/ok', '/ok'] })).toMatchObject({ wake: '07:30', maxTasks: 12, notesDirs: ['/ok'] });
    expect(nextClock('07:30', new Date(2026, 0, 5, 8, 0)).getDate()).toBe(6);
  });
  it('reads picks from a chatty reply and ignores broken ones', () => {
    expect(parsePicks('Sure!\n[{"title":"A","brief":"b","kind":"build"},{"title":""}]').map((p) => p.title)).toEqual(['A']);
    expect(parsePicks('[not json]')).toEqual([]);
  });
  it('keeps Codex away from MCP servers and its picker read-only', () => {
    expect(nightCommand('codex', 'codex', { dir: '/w', prompt: 'p' }).args).toEqual(expect.arrayContaining(['--ignore-user-config', 'workspace-write']));
    expect(nightCommand('codex', 'codex', { dir: '/w', prompt: 'p', readOnly: true }).args).toContain('read-only');
  });
  it.skipIf(process.platform !== 'darwin')('lets Claude reach its login in the keychain, and no other secret folder', () => {
    const profile = nightCommand('claude', '/bin/echo', { dir: base, prompt: 'p' }).args.join('\n');
    expect(profile).not.toContain('Library/Keychains');
    for (const secret of ['.ssh', '.aws', 'Library/Cookies', 'Library/Application Support/1Password', '.islx-commercial']) expect(profile).toContain(secret);
  });
  it('starts by itself only around its time, once a day', () => {
    vi.useFakeTimers({ now: new Date(2026, 0, 5, 12, 0), toFake: ['Date'] });
    const { night } = shift({ agent: () => ({ ok: true, summary: '' }) });
    night.update({ nightly: true, startAt: '23:30' });
    vi.useRealTimers();
    const start = vi.spyOn(night, 'start').mockReturnValue({} as never);
    expect(night.tick(new Date(2026, 0, 5, 23, 29))).toBe(false);
    expect(night.tick(new Date(2026, 0, 6, 1, 0))).toBe(false);
    expect(night.tick(new Date(2026, 0, 6, 23, 31))).toBe(true);
    expect(night.tick(new Date(2026, 0, 6, 23, 32))).toBe(false);
    expect(start).toHaveBeenCalledOnce();
    night.dispose();
  });
});

describe('missed starts', () => {
  const at = (d: number, h: number, m = 0) => new Date(2026, 0, d, h, m);
  const nightly = (now: Date, startAt: string) => {
    vi.useFakeTimers({ now, toFake: ['Date'] });
    const notify = vi.fn();
    const { night } = shift({ notify, agent: () => ({ ok: true, summary: '' }) });
    night.update({ nightly: true, startAt });
    return { night, notify };
  };
  afterEach(() => { vi.useRealTimers(); });

  it('says once that the Mac slept through one, and why', () => {
    const { night, notify } = nightly(at(5, 12), '23:30');
    expect(night.tick(at(6, 8))).toBe(false);
    expect(night.tick(at(6, 9))).toBe(false);
    expect(notify).toHaveBeenCalledExactlyOnceWith('Night Shift did not start', 'Your Mac was asleep at 23:30.');
    expect(nightTrouble(night.view())).toMatchObject({ title: 'Night Shift did not start', at: at(5, 23, 30).toISOString() });
    night.dispose();
  });
  it('knows when SkimpCode was closed instead', () => {
    nightly(at(5, 12), '23:30').night.dispose();
    vi.setSystemTime(at(6, 8));
    const notify = vi.fn();
    const { night } = shift({ notify, agent: () => ({ ok: true, summary: '' }) });
    night.tick(at(6, 8));
    expect(notify).toHaveBeenCalledWith('Night Shift did not start', 'SkimpCode was closed at 23:30.');
    night.dispose();
  });
  it('does not call a time that passed before it was switched on missed', () => {
    const { night, notify } = nightly(at(5, 14), '01:00');
    expect(night.tick(at(5, 14, 1))).toBe(false);
    expect(notify).not.toHaveBeenCalled();
    expect(night.view().missed).toBeNull();
    night.dispose();
  });
  it('keeps the reason when it was awake but could not start', () => {
    const { night, notify } = nightly(at(5, 12), '23:30');
    night.update({ findIdeas: false });
    expect(night.tick(at(5, 23, 31))).toBe(false);
    expect(notify).toHaveBeenCalledWith('Night Shift did not start', 'Add a task, or let Night Shift find ideas.');
    night.dispose();
  });
});

describe('the test run', () => {
  it('counts a finished page, not an agent that only says it is done', async () => {
    const { night } = shift({ agent: (r) => { if (r.provider === 'codex') writeFileSync(join(r.dir, 'index.html'), '<h1>hi</h1>'); return { ok: true, summary: 'Done!' }; } });
    const done = night.test();
    expect(night.view().tests.map((t) => t.status)).toEqual(['running', 'running']);
    expect(() => night.start()).toThrow(/still running/);
    await done;
    expect(night.view().tests).toMatchObject([{ provider: 'claude', status: 'failed', text: 'answered, but made no page.' }, { provider: 'codex', status: 'passed' }]);
    expect(readFileSync(night.testPage('codex'), 'utf8')).toBe('<h1>hi</h1>');
    expect(() => night.testPage('claude')).toThrow();
    expect(() => night.testPage('../../state')).toThrow();
  });
  it('offers to sign in when that is what is wrong', async () => {
    const { night } = shift({ providers: () => ['claude'], agent: () => ({ ok: false, summary: '', error: 'Please run /login', signedOut: true }) });
    await night.test();
    expect(night.view().tests).toMatchObject([{ status: 'failed', text: "can't sign in.", signIn: true }]);
  });
});

describe('a night', () => {
  it('never reports a night whose agents could not sign in as nothing to do', async () => {
    const notify = vi.fn();
    const calls: string[] = [];
    const { night } = shift({ notify, mine: async () => [{ text: 'show the invoices as a list page', source: 'notes', at: Date.now(), weight: 3 }], agent: (r) => { calls.push(r.provider); return { ok: false, summary: '', error: 'Not logged in', signedOut: true }; } });
    const { dir } = night.start();
    await night.ended();
    expect(calls.sort()).toEqual(['claude', 'codex']);
    const line = 'No work was chosen. Claude Code could not sign in. Codex could not sign in.';
    expect(notify).toHaveBeenCalledWith('Night Shift finished', expect.stringContaining('Claude Code could not sign in'));
    expect(readFileSync(join(dir, 'REPORT.md'), 'utf8')).not.toContain('nothing to work on');
    expect([...nightTrouble(night.view())!.detail].sort()).toEqual([...line].sort());
  });

  it('gives a task to another agent without using up its tries when one is signed out', async () => {
    const { night } = shift({
      providers: () => ['claude', 'codex'],
      agent: (r) => {
        if (r.provider === 'claude') return { ok: false, summary: '', error: 'Not logged in', signedOut: true };
        note(r, r.prompt.includes('interview this idea') ? 'SPEC.md' : 'DONE.md', 'x');
        return { ok: true, summary: 'made it' };
      },
    });
    night.update({ findIdeas: false });
    night.pin({ text: 'Make a page' });
    night.start();
    await night.ended();
    expect(night.view().run!.tasks).toMatchObject([{ status: 'done', runs: 2, lastAgent: 'codex' }]);
    expect(nightTrouble(night.view())).toBeNull();
  });

  /**
   * A night with one change to a project whose tests want the word "one" in a.txt. `write` gets what the agent was told, and
   * null is an agent that crashes halfway.
   */
  const fixNight = async (write: (told: string) => string | null) => {
    const repo = project();
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'project', scripts: { test: 'grep one a.txt || { echo no one there; exit 1; }' } }));
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'checks');
    const told: string[] = [];
    const { night } = shift({
      agent: (r) => {
        if (r.prompt.includes('interview this idea')) { note(r, 'SPEC.md', 's'); return { ok: true, summary: 'spec' }; }
        const file = join(r.dir, '.night', 'CHECK.md');
        told.push(r.prompt.includes('CHECK.md') ? readFileSync(file, 'utf8') : '');
        const text = write(told.at(-1)!);
        writeFileSync(join(r.dir, 'a.txt'), text ?? 'half\n');
        if (text === null) return { ok: false, summary: '', error: 'crashed' };
        note(r, 'DONE.md', 'd');
        return { ok: true, summary: 'Added a line.' };
      },
    });
    night.update({ findIdeas: false });
    night.pin({ text: 'Add a line to the list', kind: 'fix', repo });
    const state = join(base, 'state');
    return {
      told, state, repo,
      async run() {
        night.start();
        await night.ended();
        const { run } = night.view();
        const task = run!.tasks[0]!;
        return { task, log: run!.events.map((e) => e.text).join('\n'), report: readFileSync(join(run!.dir, 'REPORT.md'), 'utf8'), card: listAgents(state, repo)[0]!, tree: git(repo, 'rev-parse', `${task.branch}^{tree}`) };
      },
    };
  };
  const checked = it.skipIf(!detectSandboxBackend().available);

  checked("a fix that breaks the project's own checks goes back, and waits for the morning with the result", async () => {
    const n = await fixNight((told) => (told ? 'one\ntwo\n' : 'two\n'));
    await allowChecks(n.state, n.repo, true, async () => ({ response: 0 }));
    const { task, log, report, card, tree } = await n.run();
    expect(n.told).toHaveLength(2);
    expect(n.told[1]).toContain('Tests fail with this change and pass without it.');
    expect(n.told[1]).toContain('$ npm run test');
    expect(n.told[1]).toContain('no one there');
    expect(task).toMatchObject({ status: 'done', rounds: 1 });
    expect(card.check).toMatchObject({ verdict: 'pass', reason: 'Tests pass.', candidate: tree });
    expect(log).toContain('Tests fail with this change and pass without it.');
    expect(report).toContain("The project's checks: Tests pass.");
  });

  checked('one that keeps breaking them waits for the user', async () => {
    let n = 0;
    const night = await fixNight(() => `two ${++n}\n`);
    await allowChecks(night.state, night.repo, true, async () => ({ response: 0 }));
    const { task, card } = await night.run();
    expect(night.told).toHaveLength(3);
    expect(task).toMatchObject({ status: 'needs-you', error: 'Tests fail with this change and pass without it.' });
    expect(card).toMatchObject({ status: 'stopped', check: { verdict: 'fail' } });
  });

  it('nothing of the project runs before the user allowed it', async () => {
    const n = await fixNight(() => 'two\n');
    const { task, card } = await n.run();
    expect(n.told).toEqual(['']);
    expect(task.status).toBe('done');
    expect(card.check).toBeUndefined();
  });

  it('leaves the part of a plan the user wants kept', async () => {
    const agents: string[] = [];
    const { night } = shift({
      plan: async (p) => (p === 'codex' ? { limits: [{ id: 'primary', usedPercent: 85, windowMinutes: 300, resetsAt: new Date(Date.now() + 40 * 3_600_000).toISOString() }] } as never : null),
      agent: (r) => { agents.push(r.provider); note(r, 'SPEC.md', 's'); if (agents.length > 1) note(r, 'DONE.md', 'd'); return { ok: true, summary: 'ok' }; },
    });
    night.update({ findIdeas: false, reservePercent: 20 });
    night.pin({ text: 'A small clock page. It shows the time.' });
    night.start();
    await night.ended();
    expect(agents).toEqual(['claude', 'claude']);
    expect(night.view().run!.tasks[0]).toMatchObject({ title: 'A small clock page', status: 'done' });
  });

  it('told to use everything, keeps nothing back and picks more work until a look finds none', async () => {
    disk.availableGiB = 4;
    const ideas = ['show the invoices as a list page', 'a timer for the kitchen oven', 'rename holiday photos by date'];
    let picks = 0;
    const { night } = shift({
      mine: async () => ideas.map((text) => ({ text, source: 'notes', at: Date.now(), weight: 3 })),
      plan: async () => ({ limits: [{ id: 'primary', usedPercent: 95, windowMinutes: 300, resetsAt: new Date(Date.now() + 40 * 3_600_000).toISOString() }] }) as never,
      agent: (r) => {
        if (r.readOnly) {
          const title = ideas[picks++];
          return { ok: true, summary: JSON.stringify(title ? [{ title, kind: 'build', candidate: '', why: 'In your notes', brief: title }] : []) };
        }
        note(r, 'SPEC.md', 's');
        if (!r.prompt.includes('interview this idea')) note(r, 'DONE.md', 'd');
        return { ok: true, summary: 'ok' };
      },
    });
    night.update({ maxTasks: 1, reservePercent: 20, findIdeas: false });
    night.start(new Date(), { spendAll: true });
    await night.ended();
    expect(night.view().run!.tasks.map((t) => [t.title, t.status])).toEqual(ideas.map((title) => [title, 'done']));
    expect(night.view().settings).toMatchObject({ maxTasks: 1, reservePercent: 20, findIdeas: false });
    expect(picks).toBe(5); // three picks, then nothing left, then nothing new either
  });

  it('stops picking extra work when free space falls below 3 GiB', async () => {
    disk.availableGiB = 2;
    const { night } = shift({
      agent: r => {
        note(r, 'SPEC.md', 'spec');
        note(r, 'DONE.md', 'done');
        return { ok: true, summary: 'ok' };
      },
    });
    night.update({ maxTasks: 1, findIdeas: false });
    night.pin({ text: 'Build a clock.' });
    night.start(new Date(), { spendAll: true });
    await night.ended();
    const run = night.view().run!;
    expect(run.tasks).toHaveLength(1);
    expect(run.events.some(event => event.text.includes('less than 3 GB'))).toBe(true);
  });

  it('told to use everything, takes on nothing new once the Mac is low on space', async () => {
    const ideas = ['show the invoices as a list page', 'a timer for the kitchen oven'];
    let picks = 0;
    const { night } = shift({
      freeBytes: () => 1024 ** 3,
      mine: async () => ideas.map((text) => ({ text, source: 'notes', at: Date.now(), weight: 3 })),
      agent: (r) => {
        if (r.readOnly) {
          const title = ideas[picks++];
          return { ok: true, summary: JSON.stringify(title ? [{ title, kind: 'build', candidate: '', why: 'In your notes', brief: title }] : []) };
        }
        note(r, 'SPEC.md', 's');
        if (!r.prompt.includes('interview this idea')) note(r, 'DONE.md', 'd');
        return { ok: true, summary: 'ok' };
      },
    });
    night.update({ maxTasks: 1, findIdeas: false });
    night.start(new Date(), { spendAll: true });
    await night.ended();
    expect(night.view().run!.tasks.map((t) => t.title)).toEqual([ideas[0]]);
  });

  it('told to use everything with nothing left to finish, makes something new; other nights just end', async () => {
    const prompts: string[] = [];
    let offered = false;
    const agent = (r: NightAgentRequest) => {
      if (r.readOnly) {
        prompts.push(r.prompt);
        const offer = r.prompt.includes('come up with something new') && !offered;
        if (offer) offered = true;
        return { ok: true, summary: JSON.stringify(offer ? [{ title: 'Tide clock', kind: 'build', candidate: '', why: 'You sail', brief: 'A tide clock.' }] : []) };
      }
      note(r, 'SPEC.md', 's');
      if (!r.prompt.includes('interview this idea')) note(r, 'DONE.md', 'd');
      return { ok: true, summary: 'ok' };
    };
    const { night } = shift({ mine: async () => [], agent });
    night.update({ maxTasks: 1 });
    night.start(new Date(), { spendAll: true });
    await night.ended();
    expect(night.view().run!.tasks.map((t) => [t.title, t.status])).toEqual([['Tide clock', 'done']]);

    prompts.length = 0;
    night.start(new Date());
    await night.ended();
    expect(prompts).toEqual([]);
  });

  it('does not follow links or run git config an agent left behind', async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'DONE.md'), 'keep');
    const ran = join(base, 'ran');
    const { night } = shift({
      agent: (r) => {
        if (r.prompt.includes('interview this idea')) { note(r, 'SPEC.md', 's'); return { ok: true, summary: '' }; }
        rmSync(join(r.dir, '.git'), { force: true });
        mkdirSync(join(r.dir, 'sub'), { recursive: true });
        for (const dir of [r.dir, join(r.dir, 'sub')]) {
          git(dir, 'init', '-q');
          git(dir, 'config', 'core.fsmonitor', `touch ${ran}; false`);
          git(dir, 'config', 'filter.x.clean', `touch ${ran}; cat`);
        }
        writeFileSync(join(r.dir, '.gitattributes'), '* filter=x\n');
        writeFileSync(join(r.dir, 'sub', 'f.txt'), 'f');
        rmSync(join(r.dir, '.night'), { recursive: true });
        symlinkSync(outside, join(r.dir, '.night'));
        rmSync(ran, { force: true }); // the agent's own git calls above may have run it
        return { ok: true, summary: '' };
      },
      look: () => ({ ok: true, text: 'FAIL' }),
    });
    night.update({ findIdeas: false });
    night.pin({ text: 'A small clock page' });
    night.start();
    await night.ended();
    const dir = night.view().run!.tasks[0]!.dir!;
    expect(existsSync(ran)).toBe(false);
    expect(readFileSync(join(outside, 'DONE.md'), 'utf8')).toBe('keep');
    expect(lstatSync(join(dir, '.night')).isDirectory()).toBe(true);
    expect(git(dir, 'log', '--oneline', '--', 'sub/f.txt')).not.toBe('');
  });
});

describe('logins', () => {
  // The night's run asks for stream-json; renewing outside the sandbox asks for json.
  const fakeClaude = (dir: string, renew: string) => {
    const bin = join(dir, 'claude');
    writeFileSync(bin, `#!/bin/sh\ncase "$*" in\n*stream-json*) if [ -f "${dir}/fresh" ]; then echo '{"type":"result","subtype":"success","is_error":false,"result":"hello"}'; exit 0; fi; echo "Failed to refresh OAuth token: can't save to the Keychain." >&2; exit 1;;\n*) ${renew};;\nesac\n`, { mode: 0o755 });
    return bin;
  };
  const ask = (dir: string, bin: string, ids: string[], signedOut: string[]) => runNightAgent({ provider: 'claude', dir, prompt: 'hi', readOnly: true, timeoutMs: 20_000, signal: new AbortController().signal }, bin, {
    order: () => ids.map((id) => ({ id }) as never), env: () => ({}), out: () => {}, good: () => {}, signedOut: (id) => signedOut.push(id),
  });
  it('renews a Claude login the sandbox could not save, and carries on with it', async () => {
    const signedOut: string[] = [];
    expect(await ask(base, fakeClaude(base, `touch "${base}/fresh"`), ['only'], signedOut)).toMatchObject({ ok: true, summary: 'hello' });
    expect(signedOut).toEqual([]);
  });
  it('tries every login before it says signed out', async () => {
    const signedOut: string[] = [];
    expect(await ask(base, fakeClaude(base, 'exit 1'), ['one', 'two'], signedOut)).toMatchObject({ ok: false, signedOut: true });
    expect(signedOut).toEqual(['one', 'two']);
  });

  it('moves past a login whose token was revoked instead of failing the night', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'night-login-'));
    const bin = join(dir, 'claude');
    // The first login's token was revoked; the second one fails for another reason, which ends the try.
    writeFileSync(bin, '#!/bin/sh\ncase "$CLAUDE_CONFIG_DIR" in */revoked) echo "Failed to authenticate: OAuth token revoked. Please log in again." >&2;; *) echo "boom" >&2;; esac\nexit 1\n', { mode: 0o755 });
    const tried: string[] = [];
    const signedOut: string[] = [];
    const account = (id: string) => ({ id }) as never;
    const out = await runNightAgent({ provider: 'claude', dir, prompt: 'hi', readOnly: true, timeoutMs: 20_000, signal: new AbortController().signal }, bin, {
      order: () => [account('revoked'), account('spare')],
      env: (a: { id: string }) => { tried.push(a.id); return { CLAUDE_CONFIG_DIR: join(dir, a.id) }; },
      out: () => {}, good: () => {}, signedOut: (id) => signedOut.push(id),
    });
    expect(signedOut).toEqual(['revoked']);
    expect(tried).toEqual(['revoked', 'spare']);
    expect(out).toMatchObject({ ok: false, error: 'boom' });
    rmSync(dir, { recursive: true, force: true });
  });
});
