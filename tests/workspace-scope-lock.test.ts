// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LockPanel, lockSummary, scopeOptions } from '../src/workspace-product/v4/scope-lock';
import type { ConversationThread, WorkspaceHostClient } from '../src/workspace-product/workspaceClient';

it('offers every folder level, then files, and summarises locks', () => {
  expect(scopeOptions(['src/pay/a.ts', 'src/b.ts', 'README.md'])).toEqual(['src', 'src/pay', 'src/pay/a.ts', 'src/b.ts', 'README.md']);
  expect(lockSummary(null)).toBeNull();
  expect(lockSummary({ scope: [], protectTests: false })).toBeNull();
  expect(lockSummary({ scope: ['src/pay'], protectTests: true })).toBe('only src/pay · tests protected');
});

it('warns and disables scope lock controls when the project is not a git repository', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const setConversationLocks = vi.fn(async () => ({}));
  const client = { setConversationLocks, listWorkspaceFiles: vi.fn() } as unknown as WorkspaceHostClient;
  const thread = { conversationId: 'c1', locks: { scope: [], protectTests: false } } as unknown as ConversationThread;
  try {
    await act(async () => {
      root.render(createElement(LockPanel, { client, thread, files: ['src/a.ts'], isGitRepo: false, toast: vi.fn() }));
    });
    expect(host.textContent).toMatch(/not a git repository/i);
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[list]')?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
