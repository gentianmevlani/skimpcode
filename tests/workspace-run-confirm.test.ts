// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion';
import { expect, it, vi } from 'vitest';
import { ChatWidget } from '../src/workspace-product/v4/chat-widgets';
import type { V4Ctx } from '../src/workspace-product/v4/model';

it('Run asks inline in the command card, and a scripted click cannot confirm it', async () => {
  const runCommand = vi.fn().mockResolvedValue({ ok: true, code: 0, output: '', durationMs: 1 });
  MotionGlobalConfig.skipAnimations = true; // happy-dom rejects the widget's entrance animation when it is cancelled
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React); // this config compiles v4 JSX to React.createElement
  (window as unknown as { islx: unknown }).islx = { providerKeys: vi.fn(), runCommand };
  const raw = JSON.stringify({ type: 'commands', cwd: '~/dev/islx', items: ['pnpm test'] });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const confirm = () => host.querySelector('.cw-cmd-confirm');
  const button = (label: string) =>
    [...(confirm()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label) as HTMLButtonElement;
  try {
    await act(async () => { root.render(createElement(ChatWidget, { raw, streaming: false, ctx: { client: {} } as unknown as V4Ctx })); });
    expect(confirm()).toBeNull();

    await act(async () => { (host.querySelector('[aria-label="Run command"]') as HTMLButtonElement).click(); });
    expect(confirm()?.textContent).toContain('Run this in ~/dev/islx?');
    expect(document.activeElement).toBe(button('Run'));

    // el.click() is untrusted: it must not count as the user saying yes.
    await act(async () => { button('Run').click(); });
    expect(runCommand).not.toHaveBeenCalled();
    expect(confirm()).not.toBeNull();

    await act(async () => { button('Cancel').click(); });
    expect(confirm()).toBeNull();

    await act(async () => { (host.querySelector('[aria-label="Run command"]') as HTMLButtonElement).click(); });
    await act(async () => { confirm()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(confirm()).toBeNull();
    expect(runCommand).not.toHaveBeenCalled();
  } finally {
    await act(() => root.render(null));
    host.remove();
    delete (window as unknown as { islx?: unknown }).islx;
  }
});
