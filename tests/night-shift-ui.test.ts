// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NightShiftPanel } from '../src/workspace-product/v4/night-shift';
import { DEFAULT_NIGHT_SETTINGS, type NightView } from '../shared/night-shift';
import type { V4Ctx } from '../src/workspace-product/v4/model';

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  delete (window as { islx?: unknown }).islx;
  vi.unstubAllGlobals();
});

function baseView(overrides: Partial<NightView> = {}): NightView {
  return {
    settings: DEFAULT_NIGHT_SETTINGS,
    pins: [],
    run: null,
    providers: ['codex'],
    autopilotProblem: null,
    tests: [],
    missed: null,
    ...overrides,
  };
}

describe('NightShiftPanel UI guards and report action', () => {
  it('guards Test it now with busy state so rapid clicks or Start now cannot race during the 200ms broadcast window', async () => {
    let resolveTest!: (v: NightView) => void;
    const nightShift = vi.fn((op: string) => {
      if (op === 'state') return Promise.resolve(baseView());
      if (op === 'test') return new Promise<NightView>((r) => { resolveTest = r; });
      return Promise.resolve(baseView());
    });
    (window as { islx?: unknown }).islx = {
      providerKeys: async () => ({}),
      nightShift,
      gitBranches: async () => ({ current: 'main', local: ['main'], remote: [], github: false }),
    };
    const ctx = {
      toast: vi.fn(),
      snap: { project: { name: 'shop', repoPath: '/tmp/shop', branch: 'main' } },
    } as unknown as V4Ctx;

    await act(async () => { root.render(createElement(NightShiftPanel, { ctx })); });
    await act(async () => { await Promise.resolve(); });

    const testBtn = () => [...host.querySelectorAll('button')].find((b) => /Test it now|Testing…|Test again/.test(b.textContent ?? ''))!;
    const startBtn = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Start now'))!;

    await act(async () => { testBtn().click(); });
    expect(nightShift).toHaveBeenCalledWith('test');
    expect(testBtn().disabled).toBe(true);
    expect(testBtn().textContent).toContain('Testing…');
    expect(startBtn().disabled).toBe(true);

    // Rapid second click while test IPC is still in flight must be ignored
    await act(async () => { testBtn().click(); });
    expect(nightShift.mock.calls.filter(([op]) => op === 'test')).toHaveLength(1);

    await act(async () => {
      resolveTest(baseView({ tests: [{ provider: 'codex', status: 'passed', at: new Date().toISOString(), text: 'made a page in 3 seconds.' }] }));
    });
    expect(testBtn().disabled).toBe(false);
  });

  it('offers Open report to open REPORT.md directly when a shift has finished', async () => {
    const nightShift = vi.fn(async () => baseView({
      run: {
        id: '2026-12-25',
        dir: '/tmp/nights/2026-12-25',
        startedAt: '2026-12-25T01:00:00Z',
        endsAt: '2026-12-25T07:30:00Z',
        endedAt: '2026-12-25T05:00:00Z',
        status: 'finished',
        tasks: [],
        events: [],
      },
    }));
    (window as { islx?: unknown }).islx = {
      providerKeys: async () => ({}),
      nightShift,
      gitBranches: async () => ({ current: 'main', local: ['main'], remote: [], github: false }),
    };
    const ctx = {
      toast: vi.fn(),
      snap: { project: { name: 'shop', repoPath: '/tmp/shop', branch: 'main' } },
    } as unknown as V4Ctx;

    await act(async () => { root.render(createElement(NightShiftPanel, { ctx })); });
    await act(async () => { await Promise.resolve(); });

    const reportBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Open report');
    expect(reportBtn).toBeDefined();
    await act(async () => { reportBtn!.click(); });
    expect(nightShift).toHaveBeenCalledWith('open', { task: 'report', report: true });
  });

  it('disables New branch in <project> (fix) when the active folder is not a git repository', async () => {
    const nightShift = vi.fn(async () => baseView());
    const gitBranches = vi.fn(async () => { throw new Error('Open the root of a Git repository.'); });
    (window as { islx?: unknown }).islx = {
      providerKeys: async () => ({}),
      nightShift,
      gitBranches,
    };
    const ctx = {
      toast: vi.fn(),
      snap: { project: { name: 'SkimpCode Projects', repoPath: '/Users/test/SkimpCode Projects', branch: 'main' } },
    } as unknown as V4Ctx;

    await act(async () => { root.render(createElement(NightShiftPanel, { ctx })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 15)); });

    const fixOption = host.querySelector<HTMLOptionElement>('select[aria-label="Where the task is done"] option[value="fix"]')!;
    expect(fixOption.disabled).toBe(true);
  });
});
