// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { DarwinShadowBridge, DarwinShadowState } from '../islx/shared/types';
import { createDarwinShadowEngine } from '../packages/compounding-engine/src/darwin-shadow.mjs';
import { RepairLabPanel } from '../src/workspace-product/v4/repair-lab';

it('keeps Ratchet opt-in separate from previews, shows evidence and clears stale patches on refusal', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const initial = createDarwinShadowEngine().getState();
  const state: DarwinShadowState = {
    ...initial,
    enabled: false, enforced: false, counts: { ...initial.counts,
      localGuards: 0, activeGuards: 1, pendingGuards: 0, invalidGuards: 0, revokedGuards: 0, revokedSigners: 0 },
    ratchet: { blocked: 0, targets: [] },
  };
  const bridge = {
    previewVerifiedStdlib: vi.fn(async () => ({
      code: 'PREVIEW' as const, writtenToDisk: false as const, pack: 'signed', patch: '+ proposed styles',
      states: 30, failures: 12, images: ['data:image/png;base64,AA==','data:image/png;base64,AQ=='],
    })),
    darwinShadowState: vi.fn(async () => ({ ...state })),
    darwinShadowSetEnabled: vi.fn(async (enabled: boolean) => ({ ...state, enabled })),
    darwinShadowSetEnforced: vi.fn(async (enforced: boolean) => ({ ...state, enabled: true, enforced })),
    darwinShadowPreview: vi.fn<DarwinShadowBridge['darwinShadowPreview']>()
      .mockResolvedValueOnce({ ok: true, state: { ...state, enabled: true }, preview: {
        previewId: 'preview', timestamp: new Date().toISOString(), status: 'VERIFIED', writtenToDisk: false,
        autonomousProductionChangesAuthorized: false, attempts: 2, depth: 1, parityTests: 0, failedBefore: 1,
        tier: 'PINNED_PROBES', filePath: 'cost.ts', tests: 2, route: 'composed', beforeExpression: 'x - y',
        afterExpression: 'x + y', witness: { args: [1, -0], actual: NaN, expected: 3 },
      } })
      .mockResolvedValueOnce({ ok: false, code: 'ABSTAIN_AMBIGUOUS', state: { ...state, enabled: true } })
      .mockResolvedValueOnce({ ok: true, state: { ...state, enabled: true }, preview: {
        previewId: 'modules', timestamp: new Date().toISOString(), status: 'VERIFIED', writtenToDisk: false,
        autonomousProductionChangesAuthorized: false, attempts: 3, depth: 2, parityTests: 0, failedBefore: 1,
        tier: 'MODULE_PROBES', filePath: 'cost.ts', tests: 3, route: 'module', beforeExpression: '', afterExpression: '',
        witness: { file: 'cost.ts', exportName: 'cost', args: [{ n: 1 }], actual: { n: 0 }, expected: { n: 1 } },
        patch: 'diff --git a/cost.ts b/cost.ts', moduleCount: 3, necessaryFiles: 2,
        changes: ['cost.ts', 'helper.ts'].map(path => ({
          path, start: 0, end: 1, line: 3, column: 1, before: 'x', after: 'y', sourceHash: '', proposalHash: '',
        })),
      } }),
  } satisfies DarwinShadowBridge;
  const click = async (selector: string) => act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click(); });
  try {
    await act(async () => { root.render(createElement(RepairLabPanel, {
      bridge, project: '/project', files: ['other.ts', 'cost.ts', 'specs/cost.ts.contract.json'],
    })); });
    expect(bridge.darwinShadowSetEnabled).not.toHaveBeenCalled();
    expect(host.querySelector('input')).toBeNull();
    expect(host.querySelector('[data-testid="stdlib-preview"]')).toBeNull();
    await click('[aria-label="Enable Repair Lab"]');
    expect(bridge.darwinShadowSetEnforced).not.toHaveBeenCalled();
    expect(host.querySelector('input')?.value).toBe('cost.ts');
    await click('[data-testid="stdlib-preview"]');
    expect(bridge.previewVerifiedStdlib).toHaveBeenCalledWith('/project');
    expect(host.textContent).toContain('proposed styles');
    expect(host.querySelectorAll('figure img')).toHaveLength(2);
    await click('[data-testid="repair-preview"]');
    expect(bridge.darwinShadowPreview).toHaveBeenCalledWith({ filePath: 'cost.ts' }, '/project');
    expect(host.textContent).toContain('x + y');
    expect(host.textContent).not.toContain('proposed styles');
    expect(host.textContent).toContain('[1,-0] returned NaN');
    expect(host.textContent).toContain('2 pinned checks');
    expect(host.textContent).toContain('Skill + local edit');
    expect(host.textContent).toContain('signed history');
    expect(host.textContent).not.toContain('Dual SMT');
    await click('[data-testid="repair-preview"]');
    expect(host.textContent).not.toContain('x + y');
    expect(host.textContent).toContain('disagree');
    await click('[data-testid="repair-preview"]');
    expect(host.textContent).toContain('helper.ts');
    expect(host.textContent).toContain('2 required edits');
    expect(host.textContent).toContain('{"n":0}');
    expect(host.textContent).toContain('Copy patch');
    expect(host.textContent).not.toContain('Copy expression');
    expect(host.textContent).not.toContain('[object Object]');
    await click('[aria-label="Enforce Ratchet"]');
    expect(bridge.darwinShadowSetEnforced).toHaveBeenCalledWith(true, '/project');
    expect(host.querySelector('[aria-label="Enforce Ratchet"]')?.getAttribute('aria-checked')).toBe('true');
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('shows clear solver-missing explanations for CONTRACT_PROOF_UNAVAILABLE and DUAL_SOLVER_UNAVAILABLE', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const initial = createDarwinShadowEngine().getState();
  const state: DarwinShadowState = {
    ...initial,
    enabled: true,
    enforced: false,
    counts: { ...initial.counts, localGuards: 0, activeGuards: 1, pendingGuards: 0, invalidGuards: 0, revokedGuards: 0, revokedSigners: 0 },
    ratchet: { blocked: 0, targets: ['cost.ts'] },
  };
  const bridge = {
    previewVerifiedStdlib: vi.fn(async () => {
      throw new Error('DUAL_SOLVER_UNAVAILABLE');
    }),
    darwinShadowState: vi.fn(async () => ({ ...state })),
    darwinShadowSetEnabled: vi.fn(async (enabled: boolean) => ({ ...state, enabled })),
    darwinShadowSetEnforced: vi.fn(async (enforced: boolean) => ({ ...state, enforced })),
    darwinShadowPreview: vi.fn<DarwinShadowBridge['darwinShadowPreview']>().mockResolvedValue({
      ok: false,
      code: 'CONTRACT_PROOF_UNAVAILABLE',
      state: { ...state },
    }),
  } satisfies DarwinShadowBridge;
  const click = async (selector: string) => act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click(); });
  try {
    await act(async () => {
      root.render(createElement(RepairLabPanel, { bridge, project: '/project', files: ['cost.ts'] }));
    });
    await click('[data-testid="repair-preview"]');
    expect(host.textContent).not.toContain('Check stopped (CONTRACT_PROOF_UNAVAILABLE)');
    expect(host.textContent).toMatch(/Z3.*cvc5/i);
    await click('[data-testid="stdlib-preview"]');
    expect(host.textContent).not.toContain('Refresh the current workspace');
    expect(host.textContent).toMatch(/Z3.*cvc5/i);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    vi.unstubAllGlobals();
  }
});
