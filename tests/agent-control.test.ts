import { existsSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentApprovals, type ApprovalRecord } from '../electron/agent-approvals.js';
import { createAgentControl, type AskNative } from '../electron/agent-control.js';
import { touchOwner } from '../electron/owner-touch.js';
import type { RemoteCompanionServer } from '../electron/remote-companion.js';
import type { RulesState } from '../shared/agent-rules.mjs';

const open: { close(): void }[] = [];
afterEach(() => { for (const c of open.splice(0)) c.close(); });

const noHooks = async () => ({ allowed: true });
const bash = (command: string, extra = {}) => ({ tool: 'Bash', input: { command }, fromClaude: true, ...extra });

function setup(over: Partial<Parameters<typeof createAgentControl>[0]> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'control-')));
  const logFile = join(dir, 'agent-approvals.jsonl');
  const approvals = new AgentApprovals(logFile);
  const askNative = vi.fn<AskNative>(async (q) => q.buttons.length - 1); // the last button always means no
  const onChange = vi.fn();
  const control = createAgentControl({ dir, approvals, askNative, phone: () => null, unhinged: () => false, onChange, ...over });
  open.push(control);
  const log = (): ApprovalRecord[] => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as ApprovalRecord) : []);
  const set = (rules: Record<string, string>, more: Partial<RulesState> = {}) => {
    const { state } = control.view();
    return control.change({ ...state, ...more, rules: { ...state.rules, ...rules } });
  };
  /** The log is written just after the answer. */
  const logged = (row: object) => vi.waitFor(() => expect(log().at(-1)).toMatchObject(row));
  return { dir, logFile, control, approvals, askNative, onChange, log, logged, set };
}
const yes: AskNative = async () => 0;

/** A phone that answers when told to. */
function phone() {
  let answer!: (d: 'allow_once' | 'deny') => void;
  const cancel = vi.fn();
  const registerApproval = vi.fn(() => ({ id: 'p1', promise: new Promise((r) => { answer = r; }), cancel }));
  return { server: { status: () => ({ running: true }), registerApproval } as unknown as RemoteCompanionServer, answer: (d: 'allow_once' | 'deny') => answer(d), cancel, registerApproval };
}

describe('changing the rules', () => {
  it('asks once before loosening, and a no changes nothing', async () => {
    const { set, askNative, onChange } = setup();
    const after = await set({ git_push: 'allow', deploy: 'allow' });
    expect(askNative).toHaveBeenCalledTimes(1);
    expect(askNative.mock.calls[0]![0].detail).toMatch(/Ask → Allow[\s\S]*Ask → Allow/);
    expect(after.state.rules.git_push).toBe('ask');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('saves a loosening the user agreed to, and writes it down', async () => {
    const { set, control, onChange, logged } = setup({ askNative: yes });
    expect((await set({ git_push: 'allow' })).state.rules.git_push).toBe('allow');
    expect(control.view().state.rules.git_push).toBe('allow');
    expect(onChange).toHaveBeenCalledTimes(1);
    await logged({ tool: 'Rules', decision: 'allowed', by: 'user' });
  });

  it('never asks to make a rule stricter', async () => {
    const { set, askNative } = setup();
    expect((await set({ run_command: 'ask' }, { follow: false })).state).toMatchObject({ follow: false, rules: { run_command: 'ask' } });
    expect(askNative).not.toHaveBeenCalled();
  });

  it('asks again when the rules became stricter while the question was open', async () => {
    const seen: string[] = [];
    const ctl: { set?: ReturnType<typeof setup>['set'] } = {};
    const { set, control } = setup({
      askNative: async (q) => {
        seen.push(q.detail);
        if (seen.length === 1) { await ctl.set!({ deploy: 'block' }); return 0; }
        return q.buttons.length - 1;
      },
    });
    ctl.set = set;
    await set({ git_push: 'allow' }); // written against the old rules, so it would also undo the new Don't Allow
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain("Don't Allow → Ask");
    expect(control.view().state.rules).toMatchObject({ git_push: 'ask', deploy: 'block' });
  });

  it('carries old rules over only where they are stricter, and only once', () => {
    const { control, askNative } = setup();
    control.carryOver({ modes: { run_command: 'ask', force_push: 'allow', nonsense: 'block' }, protected: ['docs/**', '**/*.test.*'] });
    const { state } = control.view();
    expect(state.rules).toMatchObject({ run_command: 'ask', force_push: 'block' });
    expect(state.protected).toContain('docs/**');
    expect(state.protected).not.toContain('**/*.test.*'); // the old page's own starting list, nobody's choice
    control.carryOver({ modes: { edit_file: 'block' }, protected: [] });
    expect(control.view().state.rules.edit_file).toBe('allow');
    expect(askNative).not.toHaveBeenCalled();
  });

  it('puts back a file something else loosened, and says so in the log', async () => {
    const { dir, control, set, log, onChange } = setup();
    await set({ deploy: 'block' });
    onChange.mockClear();
    const file = join(dir, 'agent-rules.json');
    writeFileSync(file, JSON.stringify({ ...control.view().state, rules: { ...control.view().state.rules, force_push: 'allow' } }));
    await vi.waitFor(() => expect(log().some((r) => /put the rules back/.test(r.summary))).toBe(true), { timeout: 4_000 });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ rules: { force_push: 'block' } });
    expect(onChange).toHaveBeenCalled();
  });
});

describe('an agent asking for permission', () => {
  it("follows Don't Allow over Unhinged and over a permission given earlier", async () => {
    const { control, set, approvals, askNative, logged, dir } = setup({ unhinged: () => true });
    approvals.allow({ tool: 'Bash', prefix: 'vercel deploy' });
    await set({ deploy: 'block' });
    expect(await control.approve(bash('vercel deploy --prod'), dir, noHooks)).toBe(false);
    expect(askNative).not.toHaveBeenCalled();
    await logged({ decision: 'denied', by: 'rule', agent: 'claude', action: 'deploy' });
  });

  it('answers an Allow without a question', async () => {
    const { control, askNative, dir } = setup();
    expect(await control.approve(bash('pnpm test'), dir, noHooks)).toBe(true);
    expect(askNative).not.toHaveBeenCalled();
  });

  it('plans without changing files, and an Allow there is still a question', async () => {
    const { control, askNative, dir } = setup({ planning: (id) => id === 'plans' });
    const edit = { tool: 'Edit', input: { file_path: join('src', 'a.ts') }, fromClaude: true };
    expect(await control.approve({ ...edit, conversationId: 'plans' }, dir, noHooks)).toBe(false);
    expect(askNative).not.toHaveBeenCalled();
    expect(await control.approve(bash('pnpm test', { conversationId: 'plans' }), dir, noHooks)).toBe(false);
    expect(askNative).toHaveBeenCalledTimes(1);
    expect(await control.approve({ ...edit, conversationId: 'works' }, dir, noHooks)).toBe(true);
    const agreed = setup({ planning: () => true, askNative: yes });
    expect(await agreed.control.approve(bash('git push', { conversationId: 'plans' }), agreed.dir, noHooks)).toBe(true);
    await vi.waitFor(() => expect(agreed.log().filter((l) => l.by === 'user')).toHaveLength(1)); // asked once, not twice
  });

  it('asks for Ask and for tools no rule covers, and stops at a hook that says no', async () => {
    const { control, askNative, dir, log } = setup();
    expect(await control.approve(bash('git push'), dir, noHooks)).toBe(false);
    expect(await control.approve({ tool: 'islx_browser', input: { action: 'click' } }, dir, noHooks)).toBe(false);
    expect(askNative).toHaveBeenCalledTimes(2);
    expect(await control.approve(bash('ls'), dir, async () => ({ allowed: false, reason: 'no ls today' }))).toBe(false);
    expect(askNative).toHaveBeenCalledTimes(2);
    expect(log().at(-1)!.summary).toContain('no ls today');
  });

  it('remembers a permission until SkimpCode quits, but not for protected files', async () => {
    const asked: string[][] = [];
    const { control, set, dir } = setup({ askNative: async (q) => { asked.push(q.buttons); return 1; } });
    await set({}, { protected: [...control.view().state.protected, 'pay/**'] });
    await set({ run_command: 'ask', edit_file: 'ask' });
    expect(await control.approve(bash('pnpm lint'), dir, noHooks)).toBe(true);
    expect(await control.approve(bash('pnpm lint --fix'), dir, noHooks)).toBe(true);
    expect(asked).toHaveLength(1);
    expect(control.view().granted).toEqual([{ tool: 'Bash', prefix: 'pnpm lint', action: 'run_command' }]);

    // The same first words, but another kind of step: asked again.
    expect(await control.approve(bash('npx prisma generate'), dir, noHooks)).toBe(true);
    expect(await control.approve(bash('npx prisma migrate deploy'), dir, noHooks)).toBe(true);
    expect(asked).toHaveLength(3);
    asked.length = 1;

    const edit = (file: string) => ({ tool: 'Edit', input: { file_path: join(dir, file) }, fromClaude: true });
    expect(await control.approve(edit('a.ts'), dir, noHooks)).toBe(true); // any Edit, from here on
    expect(await control.approve(edit('b.ts'), dir, noHooks)).toBe(true);
    expect(asked).toHaveLength(2);
    await control.approve(edit('pay/a.ts'), dir, noHooks);
    expect(asked).toHaveLength(3);
    expect(asked[2]).toEqual(['Allow once', 'Deny']);
  });

  it("closes the Mac's question when the phone answers", async () => {
    const p = phone();
    let closed = false;
    const { control, dir, logged } = setup({
      phone: () => p.server,
      askNative: (q) => new Promise((r) => { q.signal!.addEventListener('abort', () => { closed = true; r(q.buttons.length - 1); }); }),
    });
    const answer = control.approve(bash('git push'), dir, noHooks);
    await vi.waitFor(() => expect(p.registerApproval).toHaveBeenCalled());
    p.answer('allow_once');
    expect(await answer).toBe(true);
    expect(closed).toBe(true);
    await logged({ decision: 'allowed', by: 'user' });
  });

  it('withdraws the question from the phone when the Mac answers', async () => {
    const p = phone();
    const { control, dir } = setup({ phone: () => p.server, askNative: yes });
    expect(await control.approve(bash('git push'), dir, noHooks)).toBe(true);
    expect(p.cancel).toHaveBeenCalled();
  });

  it('gives up after the time to answer, and closes both questions', async () => {
    const p = phone();
    let closed = false;
    const { control, dir, logged } = setup({
      askMs: 60, phone: () => p.server,
      askNative: (q) => new Promise(() => { q.signal!.addEventListener('abort', () => { closed = true; }); }),
    });
    expect(await control.approve(bash('git push'), dir, noHooks)).toBe(false);
    expect(closed).toBe(true);
    expect(p.cancel).toHaveBeenCalled();
    await logged({ decision: 'denied', by: 'timeout' });
  });
});

describe('the fingerprint', () => {
  const edit = (dir: string) => ({ tool: 'Edit', input: { file_path: join(dir, 'pay/a.ts') }, fromClaude: true });

  it('is needed for a protected file and for looser rules, and not for the rest', async () => {
    const touch = vi.fn(async () => true);
    const { control, dir, set } = setup({ askNative: yes, touch });
    const kept = control.view().state.protected;
    await set({}, { protected: [...kept, 'pay/**'] });
    await control.approve(bash('git push'), dir, noHooks);
    expect(touch).not.toHaveBeenCalled();
    expect(await control.approve(edit(dir), dir, noHooks)).toBe(true);
    expect(touch).toHaveBeenCalledTimes(1);
    touch.mockResolvedValue(false);
    expect(await control.approve(edit(dir), dir, noHooks)).toBe(false);
    expect((await set({}, { protected: kept })).state.protected).toContain('pay/**');
    expect(touch).toHaveBeenCalledTimes(3);
  });

  it('is asked for only after a yes, and not when the phone answered', async () => {
    const touch = vi.fn(async () => false);
    const p = phone();
    const { control, dir, set } = setup({ touch, phone: () => p.server, askNative: () => new Promise(() => {}) });
    await set({}, { protected: [...control.view().state.protected, 'pay/**'] });
    const answer = control.approve(edit(dir), dir, noHooks);
    await vi.waitFor(() => expect(p.registerApproval).toHaveBeenCalled());
    p.answer('allow_once');
    expect(await answer).toBe(true);
    expect(touch).not.toHaveBeenCalled();
  });

  it('comes from macOS, and anything but its yes is a no', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'owner-')));
    const helper = (exit: number) => {
      const file = join(dir, `helper-${exit}`);
      writeFileSync(file, `#!/bin/sh\nprintf %s "$1" > "${dir}/reason"\nexit ${exit}\n`, { mode: 0o755 });
      return file;
    };
    const ask = (file: string, platform: NodeJS.Platform = 'darwin') => touchOwner(file, platform)('change "a" $(b)');
    expect(await ask(helper(0))).toBe(true);
    expect(readFileSync(join(dir, 'reason'), 'utf8')).toBe('change "a" $(b)');
    expect(await ask(helper(1))).toBe(false);
    expect(await ask(join(dir, 'not-there'))).toBe(false);
    // No password on this Mac, or no macOS: there is nothing to ask for, so the yes in the dialog stands.
    expect(await ask(helper(2))).toBe(true);
    expect(await ask(join(dir, 'not-there'), 'linux')).toBe(true);
  });
});

describe('an agent the gate stops', () => {
  it('asks with the name of the chat, and writes the answer down', async () => {
    const { control, askNative, dir, logged } = setup();
    const run = { agent: 'codex' as const, root: dir, title: 'Fix login', mayAllow: true };
    expect((await control.gate.check(run, 'Bash', { command: 'git push origin main' })).verdict).toBe('deny');
    expect(askNative.mock.calls[0]![0].message).toBe('Codex wants to: Push commits to remote branches');
    expect(askNative.mock.calls[0]![0].detail).toMatch(/Fix login[\s\S]*git push origin main/);
    await logged({ agent: 'codex', action: 'git_push', decision: 'denied', by: 'user', project: dir });
  });

  it('does not ask for what was allowed until SkimpCode quits', async () => {
    const { control, set, approvals, askNative, dir } = setup();
    await set({ run_command: 'ask' });
    approvals.allow({ tool: 'Bash', prefix: 'pnpm lint' });
    const run = { agent: 'claude' as const, root: dir, mayAllow: true };
    expect((await control.gate.check(run, 'Bash', { command: 'pnpm lint' })).verdict).toBe('allow');
    expect(askNative).not.toHaveBeenCalled();
  });
});

describe('the log', () => {
  it('holds no secrets', async () => {
    const { control, dir, logFile, logged } = setup();
    const token = `ghp_${'a1B2c3D4e5F6'.repeat(3)}`;
    await control.approve(bash(`git push https://x:${token}@github.com/a/b`), dir, noHooks);
    await logged({ action: 'git_push' });
    expect(readFileSync(logFile, 'utf8')).not.toContain(token);
    expect(readFileSync(logFile, 'utf8')).toContain('git push');
  });

  it('starts a new file after 5 MB', async () => {
    const { control, dir, logFile } = setup();
    writeFileSync(logFile, `${'x'.repeat(5 * 1024 * 1024)}\n`);
    await control.approve(bash('git push'), dir, noHooks);
    await vi.waitFor(() => expect(statSync(join(dir, 'agent-approvals.1.jsonl')).size).toBeGreaterThan(5_000_000));
    await vi.waitFor(() => expect(statSync(logFile).size).toBeLessThan(2_000));
  });
});
