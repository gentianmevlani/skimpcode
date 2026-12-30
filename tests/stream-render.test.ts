// @vitest-environment happy-dom
// While an agent writes, only the words that are new may cost anything: the rest of the workspace holds still.
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../src/workspace-product/workspaceClient';
import { RECENT, sameButWords, useRecentFirst } from '../src/workspace-product/v4/stream-render';
import { ChatTable } from '../src/workspace-product/v4/chat-widgets';
import { Prose } from '../src/workspace-product/v4/work';

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React); // this config compiles v4 JSX to React.createElement
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const turn = (turnId: string, assistantText: string, more = {}) => ({ turnId, assistantText, lifecycleState: 'EXECUTING', steps: [], ...more });
const chat = (conversationId: string, turns: unknown[], more = {}) => ({ conversationId, title: conversationId, isWorking: true, updatedAt: '1', turns, ...more });
const still = chat('b', [turn('b1', 'done')]);
const old = turn('a1', 'first');
const snap = (conversations: unknown[], more = {}) => ({ lastSeq: 1, activeConversationId: 'a', project, repoFiles: [], conversations, ...more }) as unknown as WorkspaceSnapshot;
const project = { name: 'p' };
const repoFiles: string[] = [];
const base = snap([chat('a', [old, turn('a2', 'Hel')]), still], { repoFiles });

it('tells new words in a reply from every other change', () => {
  const next = (turns: unknown[], more = {}, top = {}) => snap([chat('a', turns, { updatedAt: '2', ...more }), still], { repoFiles, lastSeq: 2, ...top });
  const steps = (base.conversations[0]!.turns[1] as { steps: unknown }).steps;
  expect(sameButWords(base, base)).toBe(true);
  expect(sameButWords(base, next([old, turn('a2', 'Hello', { steps })]))).toBe(true);
  expect(sameButWords(base, next([old, turn('a2', 'Hello', { steps, lifecycleState: 'COMPLETED' })]))).toBe(false);
  expect(sameButWords(base, next([old, turn('a2', 'Hello', { steps: [{ id: 's' }] })]))).toBe(false);
  expect(sameButWords(base, next([old, turn('a2', 'Hello', { steps, usage: {} })]))).toBe(false);
  expect(sameButWords(base, next([old, turn('a2', 'Hello', { steps }), turn('a3', '')]))).toBe(false);
  expect(sameButWords(base, next([old, turn('a2', 'Hello', { steps })], { title: 'Renamed' }))).toBe(false);
  expect(sameButWords(base, next([old, turn('a2', 'Hello', { steps })], { isWorking: false }))).toBe(false);
  expect(sameButWords(base, next([old, turn('a2', 'Hello', { steps })], {}, { activeConversationId: 'b' }))).toBe(false);
  expect(sameButWords(base, snap([base.conversations[0]], { repoFiles }))).toBe(false);
});

it('reads a finished paragraph once, however long the reply grows', async () => {
  const files = new Set(['one.ts', 'two.ts']);
  const has = vi.spyOn(files, 'has');
  const openFile = () => undefined;
  const show = (text: string) => act(async () => { root.render(createElement(Prose, { text, files, openFile, streaming: true })); });
  await show('Open `one.ts` first.\n\nThen');
  expect(has).toHaveBeenCalledWith('one.ts');
  const first = host.querySelector('p');
  has.mockClear();
  await show('Open `one.ts` first.\n\nThen open `two.ts`');
  expect(has.mock.calls.flat()).toEqual(['two.ts']);
  expect(host.querySelector('p')).toBe(first);
  expect(host.textContent).toBe('Open one.ts first.Then open two.ts');
});

it('measures table rows when they move, not when the reply around them grows', async () => {
  const table = { columns: ['Case', 'Time'], rows: [['one', '12'], ['two', '30'], ['three', '9']] };
  const show = () => act(async () => { root.render(createElement(ChatTable, { table: { ...table }, live: true, inline: (s: string) => s })); });
  await show();
  const measured = vi.spyOn(HTMLTableRowElement.prototype, 'getBoundingClientRect');
  await show();
  expect(measured).not.toHaveBeenCalled();
  await act(async () => { host.querySelectorAll<HTMLButtonElement>('th button')[1]!.click(); });
  expect(measured).toHaveBeenCalled();
  expect([...host.querySelectorAll('tbody tr')].map((r) => r.querySelector('td')!.textContent)).toEqual(['two', 'one', 'three']);
});

it('opens a long chat on its latest messages, then brings in the older ones', async () => {
  const seen: number[] = [];
  const Chat = ({ id, count }: { id: string; count: number }) => { seen.push(useRecentFirst(id, count)); return null; };
  await act(async () => { root.render(createElement(Chat, { id: 'a', count: 60 })); });
  expect(seen[0]).toBe(60 - RECENT);
  expect(seen.at(-1)).toBe(0);
  seen.length = 0;
  await act(async () => { root.render(createElement(Chat, { id: 'a', count: 61 })); }); // a new message never hides old ones
  expect(new Set(seen)).toEqual(new Set([0]));
  seen.length = 0;
  await act(async () => { root.render(createElement(Chat, { id: 'b', count: 60 })); });
  expect(seen[0]).toBe(60 - RECENT);
  expect(seen.at(-1)).toBe(0);
  seen.length = 0;
  await act(async () => { root.render(createElement(Chat, { id: 'c', count: 3 })); });
  expect(new Set(seen)).toEqual(new Set([0]));
});
