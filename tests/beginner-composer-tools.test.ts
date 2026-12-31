// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MicButton, OpenRouterModelPicker, PlanModeButton } from '../src/workspace-product/v4/composer-tools';
import { startFrom } from '../src/workspace-product/v4/starters';
import type { V4Ctx } from '../src/workspace-product/v4/model';

const { catalogState, reload } = vi.hoisted(() => ({
  reload: vi.fn(),
  catalogState: {
    models: [] as Array<{ id: string; name: string; provider: string; free: boolean; created?: number; context?: number }> | null,
    error: null as string | null,
  },
}));

vi.mock('../src/workspace-product/v4/desktop', () => ({
  useOpenRouterCatalog: () => ({ models: catalogState.models, error: catalogState.error, reload }),
  shortModelName: (_: unknown, id: string) => id,
  formatPrice: (m: { free: boolean }) => (m.free ? 'Free' : '$1.00'),
  formatOpenRouterProvider: (p: string) => p.charAt(0).toUpperCase() + p.slice(1),
  openRouterProviderRank: () => 1,
  islxDesktop: () => (window as unknown as { islx?: unknown }).islx ?? null,
  runBridge: () => null,
  readPrefs: () => ({ voiceLanguage: 'en-US', voiceEngine: 'local' }),
}));

vi.mock('../src/workspace-product/v4/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/workspace-product/v4/ui')>()),
  Icon: () => null,
  showComposerMenu: () => undefined,
}));

describe('Beginner composer tools: OpenRouterModelPicker', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    reload.mockReset();
    catalogState.models = [
      { id: 'anthropic/claude-sonnet', name: 'Claude Sonnet', provider: 'anthropic', free: false },
      { id: 'stealth/mystery-alpha', name: 'Mystery Alpha', provider: 'stealth', free: true, created: 10 },
    ];
    catalogState.error = null;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    vi.unstubAllGlobals();
  });

  it('shows a clear retryable error instead of empty quotes when catalog fails to load', async () => {
    catalogState.models = [];
    catalogState.error = 'Network offline';
    await act(async () => {
      root.render(createElement(OpenRouterModelPicker, { modelId: 'anthropic/claude-sonnet', onPick: vi.fn() }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="openrouter-model-btn"]')!.click();
    });
    expect(host.textContent).not.toContain('“”');
    expect(host.textContent).toMatch(/Could not load the OpenRouter model list/i);
    const retry = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => /retry/i.test(b.textContent ?? ''))!;
    expect(retry).toBeDefined();
    await act(async () => {
      retry.click();
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('explains empty Free filter results clearly, offers Clear filters, and sets aria-pressed on all filter tabs', async () => {
    catalogState.models = [{ id: 'anthropic/claude-sonnet', name: 'Claude Sonnet', provider: 'anthropic', free: false }];
    await act(async () => {
      root.render(createElement(OpenRouterModelPicker, { modelId: 'anthropic/claude-sonnet', onPick: vi.fn() }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="openrouter-model-btn"]')!.click();
    });
    const allBtn = [...host.querySelectorAll<HTMLButtonElement>('.seg button')].find((b) => b.textContent === 'All')!;
    const freeBtn = [...host.querySelectorAll<HTMLButtonElement>('.seg button')].find((b) => b.textContent === 'Free')!;
    expect(allBtn.getAttribute('aria-pressed')).toBe('true');
    expect(freeBtn.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      freeBtn.click();
    });
    expect(freeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).not.toContain('“”');
    expect(host.textContent).toMatch(/No free models/i);

    const clearBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      /clear filters|show all models/i.test(b.textContent ?? ''),
    )!;
    expect(clearBtn).toBeDefined();
    await act(async () => {
      clearBtn.click();
    });
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(1);
  });

  it('clears stale Alpha confirmation on filter switch and dismisses only Alpha confirmation on Escape', async () => {
    await act(async () => {
      root.render(createElement(OpenRouterModelPicker, { modelId: 'anthropic/claude-sonnet', onPick: vi.fn() }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="openrouter-model-btn"]')!.click();
    });
    const alphaRow = host.querySelector<HTMLButtonElement>('[data-model-id="stealth/mystery-alpha"]')!;
    await act(async () => {
      alphaRow.click();
    });
    expect(host.querySelector('.v4-alpha-confirm')).not.toBeNull();

    // Escape in search input cancels ONLY the alpha confirmation, keeping the picker dialog open
    const search = host.querySelector<HTMLInputElement>('[data-testid="openrouter-model-search"]')!;
    await act(async () => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('.v4-alpha-confirm')).toBeNull();
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    // Re-open alpha confirm, then switch to All filter: confirmation must clear
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-model-id="stealth/mystery-alpha"]')!.click();
    });
    expect(host.querySelector('.v4-alpha-confirm')).not.toBeNull();
    const freeBtn = [...host.querySelectorAll<HTMLButtonElement>('.seg button')].find((b) => b.textContent === 'Free')!;
    await act(async () => {
      freeBtn.click();
    });
    expect(host.querySelector('.v4-alpha-confirm')).toBeNull();
  });
});

describe('Beginner composer tools: MicButton & PlanModeButton', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Reflect.deleteProperty(window, 'islx');
    Reflect.deleteProperty(window, 'SpeechRecognition');
    Reflect.deleteProperty(window, 'webkitSpeechRecognition');
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    Reflect.deleteProperty(window, 'islx');
    Reflect.deleteProperty(window, 'SpeechRecognition');
    Reflect.deleteProperty(window, 'webkitSpeechRecognition');
    vi.unstubAllGlobals();
  });

  it('recovers from SpeechRecognition.start() errors and translates cryptic browser error codes to plain English', async () => {
    const onError = vi.fn();
    let lastInstance: { onerror: ((e: { error: string }) => void) | null } | null = null;
    let shouldThrow = true;

    class FakeRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend = null;
      constructor() {
        lastInstance = this;
      }
      start() {
        if (shouldThrow) throw new Error('already started');
      }
      stop() {}
    }
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: FakeRecognition });

    await act(async () => {
      root.render(createElement(MicButton, { onText: vi.fn(), onError, onNeedsKey: vi.fn() }));
    });
    const mic = host.querySelector<HTMLButtonElement>('[data-testid="mic-btn"]')!;
    await act(async () => {
      mic.click();
    });
    // Must not remain permanently stuck in starting/disabled state
    expect(mic.disabled).toBe(false);
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/could not start dictation/i));

    shouldThrow = false;
    onError.mockClear();
    await act(async () => {
      mic.click();
    });
    await act(async () => {
      lastInstance!.onerror?.({ error: 'not-allowed' });
    });
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/microphone.*permission|blocked/i));
    expect(onError.mock.calls[0]![0]).not.toContain('not-allowed');
  });

  it('stops acquired MediaStream tracks if MicButton unmounts while getUserMedia is pending', async () => {
    const stopTrack = vi.fn();
    let resolveStream!: (s: MediaStream) => void;
    Object.defineProperty(window, 'islx', {
      configurable: true,
      value: {
        voiceMicAccess: vi.fn(async () => 'granted'),
        voiceTranscribe: vi.fn(),
      },
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(
          () =>
            new Promise<MediaStream>((res) => {
              resolveStream = res;
            }),
        ),
      },
    });

    await act(async () => {
      root.render(createElement(MicButton, { onText: vi.fn(), onError: vi.fn(), onNeedsKey: vi.fn() }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="mic-btn"]')!.click();
    });
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      resolveStream({ getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream);
    });
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it('reports a friendly message instead of a decode error when a desktop recording ends with zero audio bytes', async () => {
    const onError = vi.fn();
    const stopTrack = vi.fn();
    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      state: 'inactive' | 'recording' = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    Object.defineProperty(window, 'islx', {
      configurable: true,
      value: {
        voiceMicAccess: vi.fn(async () => 'granted'),
        voiceTranscribe: vi.fn(),
      },
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }) as unknown as MediaStream),
      },
    });

    await act(async () => {
      root.render(createElement(MicButton, { onText: vi.fn(), onError, onNeedsKey: vi.fn() }));
    });
    const mic = host.querySelector<HTMLButtonElement>('[data-testid="mic-btn"]')!;
    await act(async () => {
      mic.click();
    });
    await act(async () => {
      mic.click();
    });
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/too short/i));
    expect(mic.disabled).toBe(false);
  });

  it('explains what Plan mode does even when toggled off', async () => {
    await act(async () => {
      root.render(createElement(PlanModeButton, { active: false, onToggle: vi.fn() }));
    });
    const btn = host.querySelector<HTMLButtonElement>('[data-testid="plan-toggle"]')!;
    expect(btn.title).toMatch(/plan.*before/i);
  });
});

describe('Beginner starter launch: startFrom', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'islx');
  });

  const makeCtx = () =>
    ({
      client: {
        configureActiveModel: vi.fn(async () => undefined),
        getSnapshot: () => ({ activeConversationId: 'c1' }),
      },
      openProject: vi.fn(async () => true),
      modal: vi.fn(),
      draft: vi.fn(),
      toast: vi.fn(),
      go: vi.fn(),
    }) as unknown as V4Ctx;

  const blankStarter = {
    slug: 'clean-start',
    name: 'Clean start',
    tagline: 'Blank project',
    category: 'Start here',
    kind: 'blank' as const,
    source: true,
  };

  it('throws a clear plain-English error instead of silently doing nothing when createStarter bridge is unavailable', async () => {
    Reflect.deleteProperty(window, 'islx');
    await expect(startFrom(makeCtx(), blankStarter)).rejects.toThrow(/desktop app/i);
  });

  it('returns false quietly when the user cancels the folder picker', async () => {
    Object.defineProperty(window, 'islx', {
      configurable: true,
      value: { createStarter: vi.fn(async () => null) },
    });
    const ctx = makeCtx();
    expect(await startFrom(ctx, blankStarter)).toBe(false);
    expect(ctx.toast).not.toHaveBeenCalled();
  });

  it('joins first + draft cleanly, trims trailing slashes in project name, and tailors toast when draft is empty', async () => {
    Object.defineProperty(window, 'islx', {
      configurable: true,
      value: {
        createStarter: vi.fn(async () => ({ root: '/tmp/my-site/', draft: 'Read README.md' })),
      },
    });
    const ctx = makeCtx();
    expect(await startFrom(ctx, blankStarter, 'Start with about.html.')).toBe(true);
    expect(ctx.draft).toHaveBeenCalledWith('Start with about.html. Read README.md');
    expect(ctx.toast).toHaveBeenCalledWith('Created my-site — press Enter in the prompt box to start.');

    // Empty draft should tell the user to describe what they want to build, not press Enter on an empty box
    Object.defineProperty(window, 'islx', {
      configurable: true,
      value: {
        createStarter: vi.fn(async () => ({ root: '/tmp/fresh-app/', draft: '' })),
      },
    });
    const ctx2 = makeCtx();
    expect(await startFrom(ctx2, blankStarter)).toBe(true);
    expect(ctx2.toast).toHaveBeenCalledWith(expect.stringMatching(/Created fresh-app.*describe what you want to build/i));
  });
});
