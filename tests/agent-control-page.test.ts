// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RulesView } from '../electron/agent-control.js';
import { defaultRules, type RulesState } from '../shared/agent-rules.mjs';
import { WORKSPACE_BRIDGE_SCHEMA, WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import type { V4Ctx } from '../src/workspace-product/v4/model';
import { AuthorityPage } from '../src/workspace-product/v4/pages';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; React?: typeof React }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { React?: typeof React }).React = React;

type AgentRules = (op: string, payload?: unknown) => Promise<RulesView>;
let root: Root | null = null;
let host: HTMLElement;
let toasts: string[];

const view = (state: RulesState = defaultRules(), problem: string | null = null): RulesView => ({ state, problem, granted: [] });
/** The app's side: says yes or no to every change. */
const app = (answer: 'yes' | 'no', start = view()) => {
  let now = start;
  return vi.fn<AgentRules>(async (op, payload) => {
    if (op === 'change' && answer === 'yes') now = view(payload as RulesState);
    return now;
  });
};

async function show(agentRules?: AgentRules) {
  if (agentRules) (window as unknown as { islx: unknown }).islx = { agentRules, onAgentRules: () => () => undefined };
  const client = new WorkspaceHostClient();
  await client.loadAgentRules();
  const Page = () => {
    const [, again] = React.useState(0);
    React.useEffect(() => client.subscribe(() => again((n) => n + 1)), []);
    return createElement(AuthorityPage, { ctx: { client, snap: client.getSnapshot(), toast: (m: string) => { toasts.push(m); }, go: () => undefined, openMode: () => undefined } as unknown as V4Ctx });
  };
  root = createRoot(host);
  await act(async () => { root!.render(createElement(Page)); });
  return client;
}
const rule = (name: string) => host.querySelector<HTMLSelectElement>(`[data-testid="volition-row-${name}"] select`)!;
const choose = (el: HTMLSelectElement, value: string) => act(async () => {
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
});
const press = (text: string) => act(async () => {
  [...host.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click();
});

beforeEach(() => { toasts = []; host = document.createElement('div'); document.body.append(host); localStorage.clear(); });
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  delete (window as unknown as { islx?: unknown }).islx;
  delete (window as unknown as { islxWorkspace?: unknown }).islxWorkspace;
});

describe('the page for the rules', () => {
  it('sends a change to the app and shows what the app gives back', async () => {
    const agentRules = app('yes');
    await show(agentRules);
    await choose(rule('git_push'), 'block');
    const sent = agentRules.mock.calls.find(([op]) => op === 'change')![1] as RulesState;
    expect(sent.rules.git_push).toBe('block');
    expect(rule('git_push').value).toBe('block');
  });

  it('keeps the old value when the user says no', async () => {
    await show(app('no'));
    await choose(rule('git_push'), 'allow');
    expect(rule('git_push').value).toBe('ask');
    expect(toasts.at(-1)).toMatch(/not changed/i);
  });

  it('asks once for all rules together', async () => {
    const agentRules = app('yes');
    await show(agentRules);
    await press('Allow all');
    expect(agentRules.mock.calls.filter(([op]) => op === 'change')).toHaveLength(1);
    expect(rule('git_push').value).toBe('allow');
    expect(rule('change_guardrails').value).toBe('block');
  });

  it('has two ways of working, and keeps the old one after a no', async () => {
    const agentRules = app('no', view({ ...defaultRules(), follow: false }));
    await show(agentRules);
    const modes = () => [...host.querySelectorAll('.vol-postures button')].map((b) => [b.querySelector('b')!.textContent, b.getAttribute('aria-pressed')]);
    expect(modes()).toEqual([['Follow the rules', 'false'], ['Ask about everything', 'true']]);
    await press('Follow the rules');
    expect(modes()[1]).toEqual(['Ask about everything', 'true']);
  });

  it('says why the saved rules could not be used', async () => {
    await show(app('yes', view(defaultRules(), 'The saved rules could not be read (bad file).')));
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('could not be read');
  });

  it('says so when the app does not answer', async () => {
    await show(async () => { throw new Error('gone'); });
    expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/could not be loaded/);
  });

  it('hands over what the old page had saved, the strictest of all projects, and forgets it', async () => {
    localStorage.setItem('islx.v4.volition.shop', JSON.stringify({ modes: { run_command: 'ask', deploy: 'allow' }, protectedGlobs: ['a/**'] }));
    localStorage.setItem('islx.v4.volition.blog', JSON.stringify({ modes: { run_command: 'allow', deploy: 'block' }, protectedGlobs: ['b/**'] }));
    localStorage.setItem('islx.v4.volition.broken', '{');
    const agentRules = app('yes');
    await show(agentRules);
    expect(agentRules).toHaveBeenCalledWith('carryOver', { modes: { run_command: 'ask', deploy: 'block' }, protected: ['a/**', 'b/**'] });
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it('tries a command with the same check the agents get', async () => {
    const client = await show(app('yes', view({ ...defaultRules(), protected: ['pay/**'] })));
    expect(client.evaluateVolitionCommand('pnpm test && git push -f')).toMatchObject({ verdict: 'block', matchedAction: 'force_push' });
    expect(client.evaluateVolitionCommand('rm pay/a.ts')).toMatchObject({ verdict: 'ask', matchedAction: 'locked_path' });
    expect(client.evaluateVolitionCommand('pnpm test')).toMatchObject({ verdict: 'allow' });
  });

  it('works on a copy in the browser preview, without the app', async () => {
    await show();
    await choose(rule('git_push'), 'allow');
    expect(rule('git_push').value).toBe('allow');
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it('tells the host to ask about everything too, again in every project that is opened', async () => {
    const project = { repoPath: '/work/shop', name: 'shop' };
    const modes: Record<string, string> = {};
    (window as unknown as { islx: unknown }).islx = { agentRules: app('yes', view({ ...defaultRules(), follow: false })) };
    (window as unknown as { islxWorkspace: unknown }).islxWorkspace = {
      schema: WORKSPACE_BRIDGE_SCHEMA,
      onEvent: () => () => undefined,
      invoke: async (request: { type: string; payload: { mode?: string } }) => {
        if (request.type === 'workspace.setFlowPolicy') modes[project.repoPath] = request.payload.mode!;
        return { ok: true, snapshot: { project: { ...project }, flowPolicy: { mode: modes[project.repoPath] ?? 'flow' } } };
      },
    };
    const client = new WorkspaceHostClient();
    await client.ensureInitialized();
    expect(client.getSnapshot().flowPolicy).toBe('strict');
    Object.assign(project, { repoPath: '/work/blog', name: 'blog' });
    await client.refreshFromBridge();
    await vi.waitFor(() => expect(modes).toEqual({ '/work/shop': 'strict', '/work/blog': 'strict' }));
    expect(client.getSnapshot().flowPolicy).toBe('strict');
  });
});
