import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  url: 'https://shop.example/',
  read: {} as Record<string, unknown>,
  lookup: vi.fn<(_host: string) => Promise<{ address: string }[]>>(),
  createFromBuffer: vi.fn(),
}));

vi.mock('node:dns/promises', () => ({
  lookup: (host: string) => state.lookup(host),
}));

vi.mock('electron', () => {
  const fakeImg = (empty = false) => ({
    isEmpty: () => empty,
    resize: () => ({ toJPEG: () => Buffer.from('jpg'), toBitmap: () => Buffer.from([0, 0, 0, 255, 255, 255, 255, 255]) }),
  });
  return {
    nativeImage: {
      createFromBuffer: (buf: Buffer) => state.createFromBuffer(buf) ?? fakeImg(buf.length === 0),
    },
  };
});

vi.mock('../electron/launch-check.js', () => ({
  launchCheck: async () => [],
}));

vi.mock('../electron/feeds/social-sites.js', () => ({
  withPage: async (_opts: { phone?: boolean }, fn: (page: unknown) => Promise<unknown>) =>
    fn({
      getURL: () => state.url,
      executeJavaScriptInIsolatedWorld: async () => state.read,
      capturePage: async () => ({
        isEmpty: () => false,
        resize: () => ({ toJPEG: () => Buffer.from('shot'), toBitmap: () => Buffer.from([0, 0, 0, 255, 255, 255, 255, 255]) }),
      }),
    }),
}));

import { launchReport } from '../electron/launch-report';

beforeEach(() => {
  state.url = 'https://shop.example/';
  state.read = { title: 'Shop', description: 'Goods', firstMs: 120, bytes: 4096, requests: 3 };
  state.lookup.mockReset();
  state.lookup.mockResolvedValue([{ address: '93.184.216.34' }]);
  state.createFromBuffer.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('launchReport og:image safety', () => {
  it('blocks private and loopback og:image hosts before fetching', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    for (const bad of [
      'https://127.0.0.1/card.png',
      'https://localhost/card.png',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.8/internal.png',
      'https://[::1]/card.png',
    ]) {
      state.read = { image: bad };
      const report = await launchReport('https://shop.example');
      expect(report.picture, bad).toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();

    state.lookup.mockResolvedValueOnce([{ address: '127.0.0.1' }]);
    state.read = { image: 'https://rebind.example/card.png' };
    const rebound = await launchReport('https://shop.example');
    expect(rebound.picture).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('re-validates redirects via isPublicHost and blocks redirects to private hosts or non-https', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      const u = String(input);
      seen.push(u);
      if (u === 'https://cdn.example/card.png') {
        return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1:8080/secret.png' } });
      }
      return new Response(Buffer.from('image-bytes'), { status: 200 });
    }));
    state.read = { image: 'https://cdn.example/card.png' };
    const blocked = await launchReport('https://shop.example');
    expect(blocked.picture).toBeNull();
    expect(seen).toEqual(['https://cdn.example/card.png']);

    seen.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      const u = String(input);
      seen.push(u);
      if (u === 'https://cdn.example/start.png') {
        return new Response(null, { status: 302, headers: { location: 'https://images.example/final.png' } });
      }
      return new Response(Buffer.from('valid-image'), { status: 200 });
    }));
    state.read = { image: 'https://cdn.example/start.png' };
    const allowed = await launchReport('https://shop.example');
    expect(allowed.picture).toMatch(/^data:image\/jpeg;base64,/);
    expect(seen).toEqual(['https://cdn.example/start.png', 'https://images.example/final.png']);
  });

  it('enforces a streamed 8 MB byte cap even when content-length is omitted', async () => {
    let cancelled = false;
    const twoMb = new Uint8Array(2 * 1024 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 20) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(twoMb);
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })));
    state.read = { image: 'https://cdn.example/huge.png' };

    const report = await launchReport('https://shop.example');
    expect(report.picture).toBeNull();
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThanOrEqual(6);
    expect(state.createFromBuffer).not.toHaveBeenCalled();
  });
});
