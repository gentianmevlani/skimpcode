// The desktop side of hook trust: only a native question can switch a project's own commands on, and it shows all of them.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beforeToolHooks, hooksView, trustWorkspaceHooks, type AskUser } from '../electron/workspace-hooks';
import { hookNotice, HooksList } from '../src/workspace-product/v4/hooks-panel';

let home: string;
let repo: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-hooks-')));
  repo = join(home, 'repo');
  mkdirSync(repo);
  vi.stubEnv('HOME', home);
  vi.stubGlobal('React', React);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true });
});
function write(file: string, content: unknown, root = repo) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), typeof content === 'string' ? content : JSON.stringify(content));
}
const stop = (...commands: string[]) => ({ hooks: { Stop: [{ hooks: commands.map((command) => ({ type: 'command', command })) }] } });
/** Answers each question with the next of `answers`, and keeps what was asked. */
function user(...answers: number[]) {
  const asked: Parameters<AskUser>[0][] = [];
  const ask: AskUser = async (question) => ({ response: answers[asked.push(question) - 1] });
  return { ask, asked };
}

describe('allowing a project to run its own commands', () => {
  it('asks once, shows each exact command and where it is from, and does nothing unless told to', async () => {
    write('.skimpcode/hooks.json', stop('npm run audit'));
    write('.claude/settings.json', { apiKeyHelper: 'get-key' });
    const no = user(1);
    expect((await trustWorkspaceHooks(repo, no.ask)).project.trusted).toBe(false);
    expect(no.asked).toHaveLength(1);
    const { buttons, defaultId, cancelId, detail, message } = no.asked[0];
    expect({ defaultId, cancelId, cancel: buttons[1] }).toEqual({ defaultId: 1, cancelId: 1, cancel: 'Cancel' }); // Return and Escape both say no
    expect(message).toContain('repo');
    for (const part of ['npm run audit', '.skimpcode/hooks.json', '"get-key"', '.claude/settings.json']) expect(detail).toContain(part);

    expect((await trustWorkspaceHooks(repo, user(0).ask)).project).toMatchObject({ count: 2, trusted: true });
    expect(hooksView(repo).project.trusted).toBe(true);
  });

  it('shows a long list in parts, and allows none of it unless every part was accepted', async () => {
    const commands = Array.from({ length: 60 }, (_, i) => `step-${i} ${'x'.repeat(40)}`);
    const half = (from: number) => stop(...commands.slice(from, from + 30)).hooks.Stop;
    write('.skimpcode/hooks.json', { hooks: { SessionStart: half(0), Stop: half(30) } });
    const all = user(...Array(20).fill(0));
    const second = user(0, 1);
    expect((await trustWorkspaceHooks(repo, second.ask)).project.trusted).toBe(false);
    expect((await trustWorkspaceHooks(repo, all.ask)).project.trusted).toBe(true);
    expect(all.asked.length).toBeGreaterThan(2);
    expect(all.asked.map((q) => q.buttons[0]).slice(-2)).toEqual(['Next', 'Allow all 60']);
    const shown = all.asked.map((q) => q.detail).join('');
    for (const command of commands) expect(shown).toContain(command);
    expect(Math.max(...all.asked.map((q) => q.detail.length))).toBeLessThan(1_600); // it has to fit on a small screen
  });

  it('allows only what was on the screen, and asks one question at a time', async () => {
    write('.skimpcode/hooks.json', stop('shown'));
    const view = await trustWorkspaceHooks(repo, async () => {
      write('.skimpcode/hooks.json', stop('swapped'));
      await expect(trustWorkspaceHooks(repo, user(0).ask)).rejects.toThrow('already');
      return { response: 0 };
    });
    expect(view.project.trusted).toBe(false);
  });

  it('says what is wrong with a file it cannot read, without asking', async () => {
    write('.skimpcode/hooks.json', '{ "hooks": ');
    const { ask, asked } = user(0);
    await expect(trustWorkspaceHooks(repo, ask)).rejects.toThrow('.skimpcode/hooks.json is not valid JSON');
    expect(asked).toEqual([]);
  });
});

it("a tool Claude Code asks about does not run the project's .claude hooks a second time", async () => {
  const mark = (name: string) => ({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `echo ${name} >> "${home}/ran"` }] }] } });
  write('.claude/settings.json', mark('claude'));
  write('.skimpcode/hooks.json', mark('ours'));
  await trustWorkspaceHooks(repo, user(0).ask);
  const ran = () => { const r = existsSync(join(home, 'ran')) ? readFileSync(join(home, 'ran'), 'utf8').trim().split('\n') : []; rmSync(join(home, 'ran'), { force: true }); return r; };
  await beforeToolHooks({ tool: 'Bash', input: {}, fromClaude: true }, 'Bash: ls', { workspaceRoot: repo });
  expect(ran()).toEqual(['ours']);
  await beforeToolHooks({ tool: 'islx_app', input: {} }, 'islx_app', { workspaceRoot: repo });
  expect(ran()).toEqual(['claude', 'ours']);
});

describe('the Permissions page', () => {
  const html = () => renderToStaticMarkup(React.createElement(HooksList, { view: hooksView(repo), busy: false, act: () => undefined }));

  it("lists the project's commands with the one thing to do about them", async () => {
    expect(html()).toContain('This project has no commands of its own.');
    expect(html()).not.toContain('<button');
    write('.skimpcode/hooks.json', stop('npm run audit'));
    expect(html()).toContain('npm run audit');
    expect(html()).toContain('Review and allow');
    await trustWorkspaceHooks(repo, user(0).ask);
    expect(html()).toContain('Switch off');
    expect(html()).not.toContain('Review and allow');
  });

  it('shows damaged files, the project’s and the user’s own', () => {
    write('.skimpcode/hooks.json', '{ "hooks": ');
    write('.skimpcode/hooks.json', '{ "hooks": ', home);
    expect(html().match(/is not valid JSON/g)).toHaveLength(2);
    expect(html()).not.toContain('Review and allow'); // there is nothing to allow until it is fixed
  });

  it('is announced when a project has commands that are switched off, and only then', async () => {
    expect(hookNotice(hooksView(repo))).toBe('');
    write('.skimpcode/hooks.json', stop('npm run audit'));
    expect(hookNotice(hooksView(repo))).toMatch(/1 command .*switched off.*Permissions/);
    await trustWorkspaceHooks(repo, user(0).ask);
    expect(hookNotice(hooksView(repo))).toBe('');
    write('.skimpcode/hooks.json', '{ "hooks": ', home);
    expect(hookNotice(hooksView(repo))).toMatch(/^Cannot .*is not valid JSON/);
  });
});
