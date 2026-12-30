// What someone made or chose is never lost to a damaged file: it is kept beside the new one, and they are told.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onSavedDataProblem, readSaved, savedDataProblem, writeSaved } from '../shared/saved-data.mjs';

const CLI = process.env.SKIMPCODE_CLI || join(import.meta.dirname, '../bin/skimpcode.mjs');
const DAMAGED = '{"half": [1, 2';
let dir: string;
let told: string[];

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'saved-data-')));
  told = [];
  onSavedDataProblem((message) => told.push(message));
});
afterEach(() => {
  onSavedDataProblem(null);
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const damage = (file: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, DAMAGED);
};
/** The damaged copies kept beside this file. */
const kept = (file: string) => readdirSync(dirname(file)).filter((f) => f.startsWith(`${basename(file)}.damaged-`)).map((f) => join(dirname(file), f));

describe('a saved file', () => {
  it('that is not there yet is nothing to report', () => {
    expect(readSaved(join(dir, 'none', 'a.json'), 'notes')).toBeNull();
    expect(told).toEqual([]);
  });

  it.each([['cut off', DAMAGED], ['empty', ''], ['something else', '[1]']])('that is %s is moved aside and reported once', (_what, text) => {
    const file = join(dir, 'a.json');
    writeFileSync(file, text);
    expect(readSaved(file, 'notes')).toBeNull();
    expect(readSaved(file, 'notes')).toBeNull();
    const [copy, ...more] = kept(file);
    expect(more).toEqual([]);
    expect(readFileSync(copy!, 'utf8')).toBe(text);
    expect(told).toEqual([expect.stringContaining(copy!)]);
    expect(told[0]).toContain('your saved notes');
  });

  it('that cannot be read is left alone, and nothing is saved over it until it can', () => {
    const file = join(dir, 'a.json');
    writeFileSync(file, '{"mine":1}');
    chmodSync(file, 0o000);
    expect(readSaved(file, 'notes')).toBeNull();
    expect(told).toEqual([expect.stringMatching(/could not open your saved notes/)]);
    expect(() => writeSaved(file, { mine: 2 })).toThrow(/could not be opened/);
    chmodSync(file, 0o600);
    expect(readSaved(file, 'notes')).toEqual({ mine: 1 });
    writeSaved(file, { mine: 2 });
    expect(readSaved(file, 'notes')).toEqual({ mine: 2 });
  });

  it('is replaced in one step, private, and through a link to where it really is', () => {
    const real = join(dir, 'dotfiles', 'a.json');
    const link = join(dir, 'a.json');
    mkdirSync(dirname(real));
    writeFileSync(real, '{}');
    symlinkSync(real, link);
    writeSaved(link, { a: 1 });
    expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ a: 1 });
    expect(readdirSync(dirname(real))).toEqual(['a.json']); // nothing half written stays behind
    expect(() => writeSaved(join(real, 'under-a-file.json'), {})).toThrow();
  });

  it('problems found before anyone listens are told later', () => {
    onSavedDataProblem(null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    damage(join(dir, 'a.json'));
    readSaved(join(dir, 'a.json'), 'notes');
    expect(warn).toHaveBeenCalledOnce(); // and never silently
    warn.mockRestore();
    onSavedDataProblem((message) => told.push(message));
    expect(told).toHaveLength(1);
  });
});

/** Opens each store on a damaged file and then saves something in it. */
const STORES: [string, string, () => Promise<unknown>][] = [
  ['terminal chats', 'sessions.json', async () => {
    const { createNewSession, saveSession } = await import('../bin/tui/engine.mjs');
    saveSession(createNewSession(dir), join(dir, 'sessions.json'));
  }],
  ['terminal settings', 'config.json', async () => (await import('../bin/tui/themes.mjs')).saveTuiConfig({ mouse: false }, join(dir, 'config.json'))],
  ['logins', 'agent-accounts.json', async () => (await import('../electron/agent-logins')).addAccount('codex', 'Work', join(dir, 'agent-accounts.json'))],
  ['automations', 'automations.json', async () => {
    const { AutomationsManager } = await import('../electron/automations');
    const m = new AutomationsManager({ stateDir: dir, runBackgroundAgent: async () => ({}) as never, runSandboxCommand: async () => ({ ok: true, output: '' }) });
    await m.upsert({ name: 'Nightly', workspaceRoot: dir, trigger: { kind: 'cron', expression: '0 9 * * *' }, action: { kind: 'sandbox-command', command: 'true' } });
  }],
  ['calendars', 'calendar-feeds.json', async () => {
    const { createCalendarFeeds } = await import('../electron/calendar-feeds');
    const box = { available: () => true, encrypt: (s: string) => Buffer.from(s), decrypt: (b: Buffer) => b.toString() };
    await createCalendarFeeds({ file: join(dir, 'calendar-feeds.json'), box, fetchText: async () => 'BEGIN:VCALENDAR' }).add('https://calendar.example.com/a.ics', 'Work');
  }],
  ['tool servers', 'mcp-servers.json', async () => {
    const { loadServers, saveServers } = await import('../electron/mcp-servers');
    saveServers(dir, loadServers(dir));
  }],
  ['sandbox settings', 'sandbox-config.json', async () => new (await import('../electron/sandbox-config')).SandboxConfigStore(dir).update({ strict: true })],
  ['plan takeover settings', 'plan-takeover.json', async () => {
    const t = new (await import('../electron/plan-takeover')).PlanTakeover({ stateDir: dir, host: async () => ({}), signedIn: async () => [], usage: async () => null, logins: () => 1 } as never);
    t.dispose();
    t.configure({ enabled: true });
  }],
  ['Canvas notes', `canvas/${createHash('sha256').update('repo').digest('hex')}.json`, async () => {
    const { loadCanvas, saveCanvas } = await import('../electron/workspace-repo');
    saveCanvas(dir, 'repo', loadCanvas(dir, 'repo'));
  }],
  ['design settings', 'design-quality.json', async () => (await import('../electron/design-contract')).setDesignCheck(dir, false)],
  ['connected services', 'integrations/npm.json', async () => {
    const { createFeedsHost } = await import('../electron/feeds/feeds-host');
    const h = createFeedsHost({ stateDir: dir, protector: null, disposable: true, githubToken: async () => null, openExternal: () => undefined, fetch: vi.fn() as never }).handlers;
    await h.feedsCatalog();
    h.feedsConnect(null, 'npm', { owner: 'react' });
  }],
];
describe('opening and saving keeps a damaged file of', () => {
  it.each(STORES)('%s', async (_what, path, openAndSave) => {
    vi.stubEnv('HOME', dir);
    vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'agent-accounts.json'));
    const file = join(dir, path);
    damage(file);
    await openAndSave();
    expect(existsSync(file), 'saved again').toBe(true);
    expect(() => JSON.parse(readFileSync(file, 'utf8'))).not.toThrow();
    expect(kept(file).map((f) => readFileSync(f, 'utf8'))).toEqual([DAMAGED]);
    expect(told).toEqual([expect.stringContaining(kept(file)[0]!)]);
  });
});

it('the app shows problems that arrive together, or while a box is open, in one box', async () => {
  const { showSavedDataProblems } = await import('../electron/saved-data-notice');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const boxes: string[] = [];
  let close = () => {};
  showSavedDataProblems((detail) => { boxes.push(detail); return new Promise<void>((done) => { close = done; }); }, 1);
  savedDataProblem('one');
  savedDataProblem('two');
  await vi.waitFor(() => expect(boxes).toEqual(['one\n\ntwo']));
  savedDataProblem('three');
  savedDataProblem('four');
  expect(boxes).toHaveLength(1);
  close();
  await vi.waitFor(() => expect(boxes).toEqual(['one\n\ntwo', 'three\n\nfour']));
  close();
  vi.restoreAllMocks();
});

describe('the terminal', () => {
  const cli = (...args: string[]) => new Promise<{ out: string; err: string; code: number }>((done) => {
    const env = { ...process.env, HOME: dir, NO_COLOR: '1', ISLX_CLAUDE_BIN: join(dir, 'claude'), ISLX_ACCOUNTS_FILE: join(dir, 'agent-accounts.json') };
    execFile(process.execPath, [CLI, ...args], { cwd: dir, env }, (err, out, stderr) => done({ out, err: stderr, code: Number(err?.code ?? 0) })).stdin!.end();
  });
  const sessions = () => join(dir, '.skimpcode', 'tui-sessions.json');
  beforeEach(() => writeFileSync(join(dir, 'claude'), `#!${process.execPath}
process.stdin.on('data', () => {}).on('end', () => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Hi.', session_id: 's1', usage: {} })));
`, { mode: 0o755 }));

  it('says where the damaged chats are and starts a new list', async () => {
    damage(sessions());
    const { out, err } = await cli('exec', '--json', '-m', 'claude', 'hello');
    expect(JSON.parse(out)).toMatchObject({ ok: true, sessionId: expect.stringMatching(/^ses_/) });
    expect(err).toContain(kept(sessions())[0]);
    expect(JSON.parse(readFileSync(sessions(), 'utf8'))).toHaveLength(1);
  });

  it('does not name a chat it could not save', async () => {
    mkdirSync(dirname(sessions()));
    chmodSync(dirname(sessions()), 0o500);
    const { out, err } = await cli('exec', '--json', '-m', 'claude', 'hello');
    chmodSync(dirname(sessions()), 0o700);
    expect(JSON.parse(out)).toMatchObject({ ok: true, output: 'Hi.', sessionId: null });
    expect(err).toMatch(/could not save this chat/i);
  });
});
