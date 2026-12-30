// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));
vi.mock('../src/workspace/morf/apps/desktop/src/canvas/KineticGrid', () => ({
  KineticGrid: () => null,
}));

import { motionMimeCandidates, remuxMotionWebm } from '../electron/creative-subscription';
import { CreatePage } from '../src/workspace-product/v4/create';
import type { V4Ctx } from '../src/workspace-product/v4/model';

const flush = async () => {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

describe('Create canvas video playback stability', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    delete process.env.ISLX_FFMPEG_BIN;
  });

  it('keeps a single mounted video element across re-renders and metadata updates without duplicate keys', async () => {
    vi.stubGlobal('React', React);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    class FakeRO {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeRO);
    localStorage.setItem('islx.create.view', 'board');
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const origCreate = document.createElement.bind(document);
    let createdVideos = 0;
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      if (String(tag).toLowerCase() === 'video') createdVideos += 1;
      return origCreate(tag, opts);
    }) as typeof document.createElement);

    const item = {
      id: 'vid-1',
      kind: 'video' as const,
      prompt: 'Drone shot over misty pines',
      model: 'islx-motion',
      by: 'agent' as const,
      status: 'done' as const,
      createdAt: 1700000000000,
      aspect: '1:1',
      seconds: 10,
      path: '.islx/creative/create/vid-1.webm',
    };
    Object.defineProperty(window, 'islx', {
      configurable: true,
      value: {
        createBoard: vi.fn(async () => [item]),
        createModels: vi.fn(async () => ({ video: [{ id: 'islx-motion', label: 'SkimpCode Motion', provider: 'codex' }] })),
        providerKeys: vi.fn(async () => ({})),
      },
    });

    const ctx = {
      snap: {
        project: { name: 'demo', repoPath: '/tmp/demo' },
        activeModelConfig: { providerId: 'codex', modelId: 'auto' },
      },
      toast: vi.fn(),
      openSettings: vi.fn(),
      go: vi.fn(),
      client: {},
    } as unknown as V4Ctx;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(createElement(CreatePage, { ctx }));
      await flush();
      await flush();
    });

    const video = host.querySelector('video');
    expect(video).not.toBeNull();
    expect(createdVideos).toBe(1);

    Object.defineProperty(video!, 'videoWidth', { configurable: true, value: 1080 });
    Object.defineProperty(video!, 'videoHeight', { configurable: true, value: 1080 });
    Object.defineProperty(video!, 'duration', { configurable: true, value: Infinity });

    for (let k = 0; k < 3; k += 1) {
      await act(async () => {
        video!.dispatchEvent(new Event('loadedmetadata'));
        await flush();
      });
    }

    expect(host.querySelector('video')).toBe(video);
    expect(createdVideos).toBe(1);
    const dupKeyErrors = errorSpy.mock.calls.filter((args) => args.some((a) => String(a).includes('same key')));
    expect(dupKeyErrors).toEqual([]);

    await act(async () => {
      root.unmount();
      await flush();
    });
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
    expect(video!.getAttribute('src')).toBeNull();
  });

  it('omits opus from motion recorder MIME candidates when there is no audio track', () => {
    expect(motionMimeCandidates(false)).toEqual(['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']);
    expect(motionMimeCandidates(true)).toEqual(['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']);
  });

  it('returns the original buffer when remuxing is skipped or ffmpeg fails', async () => {
    const empty = Buffer.alloc(0);
    expect(await remuxMotionWebm(empty)).toBe(empty);

    process.env.ISLX_FFMPEG_BIN = '/usr/bin/false';
    const raw = Buffer.from('not-a-webm');
    expect(await remuxMotionWebm(raw)).toBe(raw);
  });
});
