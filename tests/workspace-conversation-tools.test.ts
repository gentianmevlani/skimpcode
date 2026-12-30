// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import { WorkPage } from '../src/workspace-product/v4/work';
import type { V4Ctx } from '../src/workspace-product/v4/model';

function events() {
  const listeners = new Set<(payload: unknown) => void>();
  return {
    listen(fn: (payload: unknown) => void) { listeners.add(fn); return () => listeners.delete(fn); },
    async emit(payload: unknown) { await act(async () => listeners.forEach((fn) => fn(payload))); },
  };
}

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function fixture() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const output = events();
  const status = events();
  const browserState = events();
  const shell = { onOutput: output.listen, onStateChanged: status.listen, spawn: vi.fn().mockResolvedValue({}), kill: vi.fn().mockResolvedValue(true) };
  const page = (id: string) => ({
    conversationId: id, activeId: 1, tabs: [{ id: 1, title: id, url: `https://${id}.test/` }],
  });
  const browser = {
    browserShow: vi.fn(async (_rect: unknown, id: string) => page(id)),
    browserBounds: vi.fn(), browserHide: vi.fn().mockResolvedValue(null),
    browserDecide: vi.fn().mockResolvedValue({ ok: true }),
    browserCommand: vi.fn(async (_cmd: unknown, id: string) => page(id)), onBrowserState: browserState.listen,
  };
  vi.stubGlobal('wholestackExecution', shell);
  vi.stubGlobal('jargonautBrowser', browser);
  const client = new WorkspaceHostClient();
  const original = client.getSnapshot();
  const conversations = ['first', 'second'].map((id) => ({ ...original.conversations[0]!, title: id, conversationId: id }));
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const render = async (id: string) => {
    const snap = { ...original, activeConversationId: id, conversations, project: { ...original.project, repoPath: '/workspace' } };
    const ctx = { client, snap, toast: vi.fn() } as unknown as V4Ctx;
    await act(async () => root.render(createElement(WorkPage, {
      ctx, modeRequest: null, composerDraft: null, fileRequest: null, visible: true,
    })));
  };
  await render('first');
  const active = () => host.querySelector<HTMLElement>('.artifact:not([hidden])');
  const click = async (selector: string) => {
    const target = host.querySelector<HTMLButtonElement>(selector);
    expect(target, selector).toBeTruthy();
    await act(async () => target!.click());
  };
  const command = async (value: string) => {
    const input = active()!.querySelector<HTMLInputElement>('.eng-terminal-body:not([hidden]) input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    return shell.spawn.mock.calls.at(-1)![0].sessionId;
  };
  const dispose = async () => { await act(async () => root.unmount()); host.remove(); };
  return { host, render, active, click, command, dispose, shell, output, status, browser, browserState, page };
}

it('keeps separate terminal tabs and background output while chat and tools collapse completely', async () => {
  const { host, render, active, click, command, dispose, shell, output, status } = await fixture();
  try {
    await click('[data-testid="pane-toggle"]');
    const first = await command('echo first');
    await click('[data-testid="term-add"]');
    await click('[data-testid="chat-toggle"]');
    expect(host.querySelector<HTMLElement>('.chat-pane-slot[data-conversation="first"] > .conversation')?.hidden).toBe(true);
    expect(host.querySelector('.v4-rail')).toBeNull();
    expect(host.querySelector('.v4-split')).toBeNull();
    await click('[data-testid="chat-toggle"]');
    await click('[aria-label="Toggle conversation list"]');
    expect(host.querySelector('.v4-rail')).toBeNull();
    await click('[data-testid="pane-toggle"]');
    expect(active()).toBeNull();

    await render('second');
    expect(active()).toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true })); });
    expect(active()?.dataset.conversation).toBe('second');
    expect(active()?.querySelectorAll('.eng-term-tab')).toHaveLength(1);
    const second = await command('echo second');
    expect(first).not.toBe(second);
    await output.emit({ sessionId: first, data: 'FIRST RESULT\n' });
    await status.emit({ id: first, state: 'exited', exitCode: 0 });
    await output.emit({ sessionId: second, data: 'SECOND RESULT\n' });
    expect(active()?.textContent).toContain('SECOND RESULT');
    expect(active()?.textContent).not.toContain('FIRST RESULT');
    await render('first');
    expect(active()).toBeNull();
    await click('[data-testid="pane-toggle"]');
    expect(active()?.querySelectorAll('.eng-term-tab')).toHaveLength(2);
    expect(active()?.textContent).toContain('FIRST RESULT');
    expect(active()?.textContent).toContain('[exit 0]');
    expect(active()?.textContent).not.toContain('SECOND RESULT');
    expect(shell.kill).not.toHaveBeenCalled();
  } finally { await dispose(); }
});

it('routes agent browser reveals, commands and approval decisions without stealing another chat', async () => {
  const { render, active, click, dispose, browser, browserState, page } = await fixture();
  try {
    await browserState.emit({ ...page('second'), agentControl: { actorLabel: 'Agent' } });
    expect(active()).toBeNull();
    await render('second');
    expect(browser.browserShow).toHaveBeenCalledWith(expect.anything(), 'second');
    await click('[aria-label="Reload"]');
    expect(browser.browserCommand).toHaveBeenCalledWith(expect.objectContaining({ kind: 'reload' }), 'second');
    const action = { id: 'click', label: 'Open the selected link', url: 'https://first.test/' };
    await browserState.emit({ ...page('first'), action });
    expect(active()?.querySelector('[data-testid="browser-action"]')).toBeNull();
    expect(active()?.querySelector<HTMLInputElement>('[aria-label="Address"]')?.value).toBe('https://second.test/');
    await render('first');
    expect(browser.browserHide).toHaveBeenCalledWith('second');
    await browserState.emit({ ...page('first'), action });
    await click('.artifact:not([hidden]) [data-testid="browser-action"] button');
    expect(browser.browserDecide).toHaveBeenCalledWith('click', 'dismiss', 'first');
    await click('[data-testid="pane-toggle"]');
    await browserState.emit({ ...page('first'), action });
    expect(active()).toBeNull();
    await render('second');
    expect(active()?.querySelector<HTMLInputElement>('[aria-label="Address"]')?.value).toBe('https://second.test/');
  } finally { await dispose(); }
});

it('shows each split thread its own side panel simultaneously right beside it', async () => {
  localStorage.setItem('islx.v4.panes./workspace', JSON.stringify(['first', 'second']));
  const { host, click, dispose, browser } = await fixture();
  try {
    await click('.chat-pane-slot[data-conversation="first"] [data-testid="pane-toggle"]');
    await click('.chat-pane-slot[data-conversation="second"] [data-testid="pane-toggle"]');
    await click('.chat-pane-slot[data-conversation="second"] [data-testid="tool-browser"]');
    const firstSlot = host.querySelector<HTMLElement>('.chat-pane-slot[data-conversation="first"]')!;
    const secondSlot = host.querySelector<HTMLElement>('.chat-pane-slot[data-conversation="second"]')!;
    expect(firstSlot.querySelector<HTMLElement>('.artifact:not([hidden]) [data-testid="dock-terminal"]:not([hidden])')).toBeTruthy();
    expect(secondSlot.querySelector<HTMLElement>('.artifact:not([hidden]) [data-testid="dock-browser"]')).toBeTruthy();
    expect(browser.browserShow).toHaveBeenCalledWith(expect.anything(), 'second');
    expect(host.querySelectorAll('.artifact:not([hidden])')).toHaveLength(2);
    // Toggling hide-chat on the first slot leaves the second slot's conversation visible.
    await click('.chat-pane-slot[data-conversation="first"] [data-testid="chat-toggle"]');
    expect(firstSlot.querySelector<HTMLElement>(':scope > .conversation')?.hidden).toBe(true);
    expect(secondSlot.querySelector<HTMLElement>(':scope > .conversation')?.hidden).toBe(false);
  } finally { await dispose(); }
});

it('picks a browser element from the panel toolbar, beside the more menu', async () => {
  const f = await fixture();
  const browserPick = vi.fn(async (_id: string) => null);
  Object.assign(f.browser, { browserPick });
  try {
    await f.click('[data-testid="pane-toggle"]');
    const bar = f.active()!.querySelector('.mode-switcher')!;
    const pick = bar.querySelector<HTMLButtonElement>('[data-testid="pick-element"]')!;
    expect(pick.nextElementSibling?.querySelector('[data-testid="more-tools"]')).toBeTruthy();
    // From any tab it opens the browser and starts one pick there; a second click works with the browser already open.
    await act(async () => { pick.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(f.active()!.querySelector('[data-testid="dock-browser"]')).toBeTruthy();
    expect(browserPick.mock.calls).toEqual([['first']]);
    await act(async () => { f.active()!.querySelector<HTMLButtonElement>('[data-testid="pick-element"]')!.click(); });
    expect(browserPick).toHaveBeenCalledTimes(2);
  } finally {
    await f.dispose();
  }
});

it('keeps the title bar, whose popups open over the page, above the Home toolbar that would take their clicks', () => {
  const layer = (file: string, rule: RegExp) => Number(rule.exec(readFileSync(join(process.cwd(), file), 'utf8'))![1]);
  expect(layer('src/workspace-product/v4/v4-live.css', /\n  \.titlebar \{[^}]*?z-index: (\d+)/))
    .toBeGreaterThan(layer('src/workspace/morf/apps/desktop/src/widgets.css', /> \.home-toolbar \{[^}]*?z-index: (\d+)/));
});

