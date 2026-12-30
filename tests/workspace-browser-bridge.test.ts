import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { startBrowserBridge } from '../electron/workspace-browser-bridge';
import type { AgentBrowserDriver } from '../electron/workspace-browser';
import { createDesktopProviderRouter, islxToolsServer } from '../electron/workspace-host-ipc';
// @ts-expect-error plain ESM without types
import { appTool, approveTool, browserTool, checkTool } from '../packages/islx-mcp/src/tools.mjs';

const page = {
  title: 'Docs', url: 'https://example.com/', text: 'Hello page', truncated: false,
  controls: [{ id: 3, kind: 'link' as const, label: 'Pricing', destination: 'https://example.com/pricing' }],
};

describe('in-app browser bridge for agent turns', () => {
  it('drives the browser through islx_browser, and only with the token', async () => {
    const acted: unknown[] = [];
    const marks: unknown[] = [];
    const driver: AgentBrowserDriver = {
      mark: async (kind, target) => { marks.push([kind, target]); return { ok: true, message: 'Marked.' }; },
      open: async (url) => ({ url, title: 'Docs' }),
      read: async () => page,
      act: async (action) => { acted.push(action); return { ok: true, message: 'Browser action performed.' }; },
    };
    const bridge = await startBrowserBridge(driver);
    const env = { ISLX_BROWSER_BRIDGE: bridge.url, ISLX_BROWSER_TOKEN: bridge.token };

    const denied = await fetch(bridge.url, { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{"op":"read"}' });
    expect(denied.status).toBe(401);
    const wrong = await browserTool({ action: 'read' }, { ...env, ISLX_BROWSER_TOKEN: 'x'.repeat(64) });
    expect(wrong.isError).toBe(true);

    const opened = await browserTool({ action: 'open', url: 'https://example.com/' }, env);
    expect(opened.content[0].text).toContain('Opened https://example.com/');

    const read = await browserTool({ action: 'read' }, env);
    expect(read.content[0].text).toContain('Hello page');
    expect(read.content[0].text).toContain('[3] link "Pricing" -> https://example.com/pricing');

    for (const action of ['point', 'circle', 'highlight']) {
      expect((await browserTool({ action, target: 3 }, env)).isError).toBeFalsy();
    }
    expect((await browserTool({ action: 'circle', target: -1 }, env)).isError).toBe(true);
    expect(marks).toEqual([['point', 3], ['circle', 3], ['highlight', 3]]);
    expect(acted).toHaveLength(0);
    const clicked = await browserTool({ action: 'click', target: 3 }, env);
    expect(clicked.isError).toBeFalsy();
    expect(acted).toEqual([{ kind: 'click', target: 3 }]);

    const bad = await browserTool({ action: 'click', target: 'Pricing' }, env);
    expect(bad.isError).toBe(true);
    expect(acted).toHaveLength(1);

    const none = await browserTool({ action: 'read' }, {});
    expect(none.isError).toBe(true);
  });

  it('passes islx_app info and inspect to the app, with only clean targets', async () => {
    const driver: AgentBrowserDriver = { open: async (url) => ({ url, title: '' }), read: async () => page, act: async () => ({ ok: true, message: '' }) };
    const calls: unknown[] = [];
    let approved = true;
    const bridge = await startBrowserBridge(driver, undefined, async () => approved, async (action, target) => {
      calls.push({ action, target });
      return action === 'info' ? { builtAt: '2026-12-10T02:40:00Z' } : { found: true, selectionWorks: false };
    });
    const env = { ISLX_BROWSER_BRIDGE: bridge.url, ISLX_BROWSER_TOKEN: bridge.token };

    const info = await appTool({ action: 'info' }, env);
    expect(info.isError).toBeFalsy();
    expect(info.content[0].text).toContain('2026-12-10T02:40:00Z');
    await appTool({ action: 'inspect', selector: '.bubble', x: 'nope' }, env);
    await appTool({ action: 'inspect', x: 10, y: 20 }, env);
    expect(calls).toEqual([
      { action: 'info', target: {} },
      { action: 'inspect', target: { selector: '.bubble' } },
      { action: 'inspect', target: { x: 10, y: 20 } },
    ]);

    expect((await appTool({ action: 'delete' }, env)).isError).toBe(true);
    expect((await appTool({ action: 'info' }, {})).isError).toBe(true);
    await appTool({ action: 'circle', selector: '.bubble' }, env);
    expect(calls.at(-1)).toEqual({ action: 'circle', target: { selector: '.bubble' } });
    approved = false;
    expect((await appTool({ action: 'highlight', selector: '.bubble' }, env)).isError).toBe(true);
    expect((await appTool({ action: 'inspect' }, env)).isError).toBe(true);
    expect(calls).toHaveLength(4);
    const bare = await startBrowserBridge(driver);
    expect((await appTool({ action: 'info' }, { ISLX_BROWSER_BRIDGE: bare.url, ISLX_BROWSER_TOKEN: bare.token })).isError).toBe(true);
  });

  it('returns a screenshot as an image the agent can see', async () => {
    const driver: AgentBrowserDriver = {
      open: async (url) => ({ url, title: '' }),
      read: async () => page,
      act: async () => ({ ok: true, message: '' }),
      screenshot: async () => ({ url: 'http://localhost:5199/', title: 'SkimpCode', width: 1280, height: 800, png: 'iVBORw0KGgo=' }),
    };
    const bridge = await startBrowserBridge(driver);
    const env = { ISLX_BROWSER_BRIDGE: bridge.url, ISLX_BROWSER_TOKEN: bridge.token };
    const shot = await browserTool({ action: 'screenshot' }, env);
    expect(shot.isError).toBeFalsy();
    expect(shot.content[1]).toEqual({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' });
    expect(shot.structuredContent).toEqual({ ok: true, url: 'http://localhost:5199/', title: 'SkimpCode', width: 1280, height: 800 });

    const bare = await startBrowserBridge({ ...driver, screenshot: undefined });
    const missing = await browserTool({ action: 'screenshot' }, { ISLX_BROWSER_BRIDGE: bare.url, ISLX_BROWSER_TOKEN: bare.token });
    expect(missing.isError).toBe(true);
  });

  it('answers Claude Code permission prompts through islx_approve with the user\'s choice', async () => {
    const driver: AgentBrowserDriver = { open: async (url) => ({ url, title: '' }), read: async () => page, act: async () => ({ ok: true, message: '' }) };
    const asked: unknown[] = [];
    let answer = true;
    const bridge = await startBrowserBridge(driver, undefined, async (req) => { asked.push(req); return answer; });
    const env = { ISLX_BROWSER_BRIDGE: bridge.url, ISLX_BROWSER_TOKEN: bridge.token };
    const input = { command: 'npx vite', description: 'Start the dev server' };
    const decision = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text);

    expect(decision(await approveTool({ tool_name: 'Bash', input }, env))).toEqual({ behavior: 'allow', updatedInput: input });
    expect(asked).toEqual([{ tool: 'Bash', input, fromClaude: true }]);

    answer = false;
    expect(decision(await approveTool({ tool_name: 'Bash', input }, env)).behavior).toBe('deny');
    // No app, wrong token, or an app without approvals: denied, never allowed.
    expect(decision(await approveTool({ tool_name: 'Bash', input }, {})).behavior).toBe('deny');
    expect(decision(await approveTool({ tool_name: 'Bash', input }, { ...env, ISLX_BROWSER_TOKEN: 'x'.repeat(64) })).behavior).toBe('deny');
    const bare = await startBrowserBridge(driver);
    expect(decision(await approveTool({ tool_name: 'Bash', input }, { ISLX_BROWSER_BRIDGE: bare.url, ISLX_BROWSER_TOKEN: bare.token })).behavior).toBe('deny');
  });
});

it('takes a request for the checks of a project to the app, and says when the agent that made it is gone', async () => {
  const driver: AgentBrowserDriver = { open: async (url) => ({ url, title: '' }), read: async () => page, act: async () => ({ ok: true, message: '' }) };
  const seen: unknown[] = [];
  let answer: () => Promise<string> = async () => 'Tests pass.';
  let agent: AbortSignal | undefined;
  const bridge = await startBrowserBridge(driver, undefined, undefined, undefined, (chat, root, base, signal, prove) => {
    seen.push([chat, root, base, prove]);
    agent = signal;
    return answer();
  });
  // Any agent has its work checked. Only Agent SKIM1.0 also has rules proven: it has other credentials in the same chat.
  const skim = bridge.forConversation('chat-1', true);
  const { url, token } = bridge.forConversation('chat-1');
  expect([skim.skim, bridge.forConversation('chat-1').skim]).toEqual([true, undefined]);
  expect((await checkTool({}, '/project', { ISLX_BROWSER_BRIDGE: skim.url, ISLX_BROWSER_TOKEN: token })).isError).toBe(true);
  expect(seen).toEqual([]);
  await checkTool({}, '/project', { ISLX_BROWSER_BRIDGE: skim.url, ISLX_BROWSER_TOKEN: skim.token });
  expect(seen.splice(0)).toEqual([['chat-1', '/project', undefined, true]]);
  const env = { ISLX_BROWSER_BRIDGE: url, ISLX_BROWSER_TOKEN: token };
  // Codex shows its model only the structured part, and Skimmer's own loop wants `ok` there.
  expect(await checkTool({}, '/project', env)).toEqual({ content: [{ type: 'text', text: 'Tests pass.' }], structuredContent: { ok: true, text: 'Tests pass.' } });
  await checkTool({ base: 'main' }, '/project', env);
  expect(seen).toEqual([['chat-1', '/project', undefined, false], ['chat-1', '/project', 'main', false]]);
  expect(agent!.aborted).toBe(false);

  answer = async () => { throw new Error('Make a first commit.'); };
  expect(await checkTool({}, '/project', env)).toMatchObject({ isError: true, content: [{ text: 'Make a first commit.' }] });
  expect((await checkTool({}, '/project', {})).isError).toBe(true);
  const bare = await startBrowserBridge(driver);
  expect((await checkTool({}, '/project', { ISLX_BROWSER_BRIDGE: bare.url, ISLX_BROWSER_TOKEN: bare.token })).isError).toBe(true);

  // Stopping a turn kills the agent and its tool server, and that closes the connection.
  answer = () => new Promise(() => {});
  const turn = new AbortController();
  const waiting = fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ op: 'check', root: '/project' }), signal: turn.signal });
  waiting.catch(() => {});
  await vi.waitFor(() => expect(seen).toHaveLength(4));
  expect(agent!.aborted).toBe(false);
  turn.abort();
  await vi.waitFor(() => expect(agent!.aborted).toBe(true));
});


it('binds each MCP credential to its issuing conversation and revokes it on deletion', async () => {
  const bridge = await startBrowserBridge((id) => ({
    open: async (url) => ({ url, title: id }),
    read: async () => ({ ...page, text: `Page for ${id}` }),
    act: async () => ({ ok: true, message: '' }),
  }));
  const first = bridge.forConversation('a');
  const second = bridge.forConversation('b');
  const read = (url: string, token: string) => browserTool({ action: 'read' }, { ISLX_BROWSER_BRIDGE: url, ISLX_BROWSER_TOKEN: token });
  expect(bridge.forConversation('a')).toEqual(first);
  expect((await read(first.url, first.token)).content[0].text).toContain('Page for a');
  expect((await read(second.url, first.token)).isError).toBe(true);
  bridge.forget('a');
  expect((await read(first.url, first.token)).isError).toBe(true);
  expect(bridge.forConversation('a').token).not.toBe(first.token);
  expect((await read(second.url, second.token)).content[0].text).toContain('Page for b');
});
