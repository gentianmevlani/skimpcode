// @vitest-environment happy-dom
/** The panel shows what the project's checks said about an agent's work, and every control reaches the app. */
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BackgroundAgents } from '../src/workspace-product/v4/background-agents';

const done = { id: 'a1', branch: 'skimpcode/agent-a1', prompt: 'let sum take any number', provider: 'claude', status: 'done', startedAt: '', endedAt: '', activity: [], files: 2 };
const failed = {
  verdict: 'fail', reason: 'Tests fail with this change and pass without it.',
  checks: [{ kind: 'typecheck', command: 'npm run typecheck', status: 'passed' }, { kind: 'test', command: 'npm run test', status: 'broken', output: '-1 !== 5' }],
};
let state: { agents: any[]; providers: string[]; checks: { commands: string[]; allowed: boolean; problem: string } };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let changed: (a: unknown) => void;
const answers = async (op: string, payload?: Record<string, unknown>): Promise<unknown> => {
  if (op === 'list') return state;
  if (op === 'allow-checks') return (state = { ...state, checks: { ...state.checks, allowed: payload!.on === true } }).checks.allowed;
  return op === 'diff' ? '' : {};
};
const agents = vi.fn(answers);

const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
const press = (name: string) => act(async () => { button(name)!.click(); });
const box = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]');
const open = async () => {
  await act(async () => { root.render(createElement(BackgroundAgents)); });
  await act(async () => { host.querySelector<HTMLButtonElement>('.eng-bga-head')?.click(); });
};

beforeEach(() => {
  state = { agents: [done], providers: ['claude'], checks: { commands: ['npm run typecheck', 'npm run test'], allowed: false, problem: '' } };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  vi.stubGlobal('islx', { agents, onAgentsChanged: (fn: typeof changed) => { changed = fn; return () => undefined; } });
  vi.clearAllMocks();
  agents.mockImplementation(answers);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.unstubAllGlobals();
});

it('says which checks would run, and turns them on and off', async () => {
  await open();
  expect(box()!.closest('label')!.textContent).toBe('Check finished work with npm run typecheck and npm run test');
  expect(box()!.checked).toBe(false);
  await act(async () => { box()!.click(); });
  expect(agents).toHaveBeenCalledWith('allow-checks', { on: true });
  expect(box()!.checked).toBe(true);
  await act(async () => { box()!.click(); });
  expect(agents).toHaveBeenCalledWith('allow-checks', { on: false });
  expect(box()!.checked).toBe(false);
});

it('stays off when the user says no to the question', async () => {
  await open();
  agents.mockResolvedValueOnce(false);
  await act(async () => { box()!.click(); });
  expect(box()!.checked).toBe(false);
});

it('offers nothing to turn on in a project without checks, and says when they cannot be read', async () => {
  state.checks = { commands: [], allowed: false, problem: '' };
  await open();
  expect(box()).toBeNull();
  state = { ...state, checks: { commands: [], allowed: false, problem: 'package.json cannot be read: Unexpected token' } };
  await act(async () => { root.unmount(); root = createRoot(host); root.render(createElement(BackgroundAgents)); });
  expect(host.textContent).toContain('package.json cannot be read: Unexpected token');
});

it('checks finished work on request, follows it, and can stop it', async () => {
  await open();
  await press('Check work');
  expect(agents).toHaveBeenCalledWith('check', { id: 'a1' });
  await act(async () => { changed({ ...done, check: { verdict: 'running', reason: 'Running tests', checks: [] } }); });
  expect(host.querySelector('.eng-bga-head')!.textContent).toContain('Checking');
  expect(host.querySelector('.eng-bga-now')!.textContent).toBe('Running tests');
  expect(button('Check work')).toBeUndefined();
  await press('Stop checking');
  expect(agents).toHaveBeenCalledWith('stop', { id: 'a1' });
});

it('shows a failure before the work is used, with what the failing check said', async () => {
  state.agents = [{ ...done, check: failed }];
  await open();
  expect(host.querySelector('.eng-bga-head')!.textContent).toContain('Finished · 2 files · checks fail');
  const result = host.querySelector('.eng-bga-check')!;
  expect(result.classList.contains('fail')).toBe(true);
  expect(result.textContent).toContain('Tests fail with this change and pass without it.');
  expect([...result.querySelectorAll('li')].map((li) => li.querySelector('summary')?.textContent ?? li.textContent)).toEqual(['npm run typecheck passes', 'npm run test fails']);
  expect(result.querySelector('details pre')!.textContent).toBe('-1 !== 5');
  expect(button('Check again')).toBeTruthy();
});

it('does not call a check that ran out of time a failure', async () => {
  state.agents = [{ ...done, check: { verdict: 'inconclusive', reason: 'Tests do not finish within 10 minutes without this change either, so that says nothing about it.', checks: [{ kind: 'test', command: 'npm run test', status: 'too-slow', output: 'Stopped after 10 minutes.' }] } }];
  await open();
  expect(host.querySelector('.eng-bga-head')!.textContent).toContain('checks unclear');
  expect(host.querySelector('.eng-bga-check summary')!.textContent).toBe('npm run test ran out of time');
});

it('does not offer to check an agent that changed nothing or still works', async () => {
  state.agents = [{ ...done, files: 0 }];
  await open();
  expect(button('Check work')!.disabled).toBe(true);
  await act(async () => { changed({ ...done, status: 'running', check: { verdict: 'running', reason: 'Running lint', checks: [] } }); });
  expect(button('Check work')).toBeUndefined();
  expect(button('Stop')).toBeTruthy();
});

it('has failed CI fixed on request or by itself, for someone with Agent SKIM1.0, also without Claude Code and Codex', async () => {
  state = { ...state, agents: [], providers: [], ci: { watched: false } } as never;
  agents.mockImplementation(async (op, payload) => {
    if (op === 'list') return state;
    if (op === 'fix-ci') return 'Agent SKIM1.0 is working on it: check: Run npm test.';
    if (op === 'watch-ci') return ((state as any).ci = { watched: payload!.on === true }).watched;
    return {};
  });
  await open();
  await press('Fix failed CI');
  expect(agents).toHaveBeenCalledWith('fix-ci', undefined);
  expect(host.textContent).toContain('Agent SKIM1.0 is working on it: check: Run npm test.');
  const itself = () => [...host.querySelectorAll('label')].find((l) => l.textContent!.includes('by itself'))!.querySelector('input')!;
  expect(itself().checked).toBe(false);
  await act(async () => { itself().click(); });
  expect(agents).toHaveBeenCalledWith('watch-ci', { on: true });
  expect(itself().checked).toBe(true);
  expect(button('Start agent')).toBeUndefined(); // There is no Claude Code or Codex to start.
});

it('shows nothing about failed CI without a seat', async () => {
  await open();
  expect(button('Fix failed CI')).toBeUndefined();
  expect(host.textContent).not.toContain('by itself');
});
