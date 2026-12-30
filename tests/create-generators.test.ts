import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTool } from '../packages/islx-mcp/src/tools.mjs';
import { CREATE_MODELS, registerCreativeStudio, type CreateKind } from '../electron/creative-studio';
import { startBrowserBridge } from '../electron/workspace-browser-bridge';
import type { AgentBrowserDriver } from '../electron/workspace-browser';

const handlers = vi.hoisted(() => new Map<string, Function>());
const proto = vi.hoisted(() => ({ handler: null as ((req: Request) => Response | Promise<Response>) | null }));
const shellMock = vi.hoisted(() => ({ openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }));
/** What Codex was asked to draw, and the pictures the motion clip was made of. */
const plan = vi.hoisted(() => ({ prompts: [] as string[], pictures: [] as string[][], lent: [] as string[][], now: 0, most: 0 }));
vi.mock('electron', () => ({
  ipcMain: { removeHandler: vi.fn(), handle: (name: string, fn: Function) => handlers.set(name, fn) },
  session: { defaultSession: { setDisplayMediaRequestHandler: vi.fn() } },
  protocol: { handle: vi.fn((_scheme: string, fn: (req: Request) => Response | Promise<Response>) => { proto.handler = fn; }) },
  shell: shellMock,
  BrowserWindow: class {}, net: {},
}));
vi.mock('../electron/creative-subscription', () => ({
  codexScore: async () => ({ bpm: 120, chords: [[60, 64, 67]], melody: [] }),
  codexRun: async () => '<html><h1>Report</h1></html>',
  codexImage: async (dir: string, prompt: string) => {
    plan.prompts.push(prompt);
    plan.lent.push(readdirSync(dir));
    writeFileSync(join(dir, 'out.png'), 'still');
    return join(dir, 'out.png');
  },
  renderMotion: async (spec: { images: string[] }) => {
    plan.pictures.push(spec.images.map((f) => basename(f)));
    plan.now += 1; plan.most = Math.max(plan.most, plan.now);
    await new Promise((r) => setTimeout(r, 5));
    plan.now -= 1;
    return Buffer.from('webm');
  },
}));

let root: string;
let studio: ReturnType<typeof registerCreativeStudio>;
const call = (name: string, ...args: unknown[]) => handlers.get('islx:' + name)!(null, root, ...args);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'create-launch-'));
  studio = registerCreativeStudio({ key: () => 'fixture' });
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

const OR = 'https://openrouter.ai/api/v1';
const XAI = 'https://api.grok.com/v1';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvNAAAAAElFTkSuQmCC';
const cases = Object.entries(CREATE_MODELS).flatMap(([kind, models]) =>
  models.filter(m => m.provider !== 'codex').map(m => ({ kind: kind as CreateKind, model: m.id })));

it.each(cases)('persists $kind from $model, reads the board and restores a deleted output', async ({ kind, model }) => {
  const entry = CREATE_MODELS[kind].find(m => m.id === model)!;
  const load = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === 'https://cdn.example/video.mp4') {
      expect(init.headers).toBeUndefined();
      return new Response('....ftypisom');
    }
    // OpenRouter / xAI generators (each answers its own shape).
    if (url === OR + '/videos/models') return Response.json({ data: CREATE_MODELS.video.map(m => ({ id: m.id, supported_durations: [4, 6, 8], supported_aspect_ratios: ['16:9', '9:16'] })) });
    if (url === OR + '/videos/job-1/content') {
      expect(init.headers).toMatchObject({ authorization: 'Bearer fixture' });
      return new Response('....ftypisom');
    }
    if (url === XAI + '/videos/req-1') return Response.json({ status: 'done', video: { url: 'https://cdn.example/video.mp4' } });
    if (entry.provider === 'openrouter' || entry.provider === 'xai') {
      expect(init.headers).toMatchObject({ authorization: 'Bearer fixture' });
      const body = JSON.parse(String(init.body));
      if (kind === 'image' || kind === 'logo') {
        expect(url).toBe(entry.provider === 'xai' ? XAI + '/images/generations' : OR + '/images');
        expect(body.model).toBe(model);
        return Response.json({ data: [{ b64_json: PNG }] });
      }
      if (kind === 'video' && entry.provider === 'xai') {
        expect(url).toBe(XAI + '/videos/generations');
        expect(body).toMatchObject({ model, duration: 10 });
        return Response.json({ request_id: 'req-1' });
      }
      if (kind === 'video') {
        expect(url).toBe(OR + '/videos');
        expect(body).toMatchObject({ model, duration: 8, aspect_ratio: '16:9' });
        return Response.json({ id: 'job-1', status: 'completed', unsigned_urls: [OR + '/videos/job-1/content'] });
      }
      if (kind === 'voice' && entry.provider === 'xai') {
        expect(url).toBe(XAI + '/tts');
        expect(body).toMatchObject({ text: 'Test', voice_id: 'eve' });
        return new Response('ID3 mp3 fixture');
      }
      if (kind === 'voice') {
        expect(url).toBe(OR + '/audio/speech');
        expect(body).toMatchObject({ model, input: 'Test', voice: entry.voices![0] });
        return new Response(body.response_format === 'wav' ? 'RIFF\0\0\0\0WAVEfmt ' : 'ID3 mp3 fixture');
      }
      expect(url).toBe(OR + '/chat/completions');
      expect(body).toMatchObject({ model, modalities: ['audio', 'text'], stream: true });
      const chunk = (t: string) => `data: ${JSON.stringify({ choices: [{ delta: { audio: { data: Buffer.from(t).toString('base64') } } }] })}\n\n`;
      return new Response(chunk('ID3 mp3 ') + chunk('fixture') + 'data: [DONE]\n\n');
    }
    const body = JSON.parse(String(init.body));
    if (kind === 'video') {
      expect(url).toBe('https://api.higgsfield.ai/' + model);
      expect(body.duration).toBe(10);
      return Response.json({ video: { url: 'https://cdn.example/video.mp4' } });
    }
    if (kind === 'song') {
      expect(body).toMatchObject({ model_id: model, music_length_ms: 10000 });
      return new Response('ID3 fixture');
    }
    expect(url).toContain('/models/' + model + ':generateContent');
    const part = kind === 'document' ? { text: '<html><h1>Report</h1></html>' } : { inlineData: { mimeType: 'image/png', data: PNG } };
    return Response.json({ candidates: [{ content: { parts: [part] } }] });
  });
  vi.stubGlobal('fetch', load);
  const job = studio.generate(root, { kind, prompt: 'Test', model, seconds: 10 });
  const result = await job.done;
  expect(result).toMatchObject({ status: 'done', model });
  expect(call('createBoard')[0]).toEqual(result);
  const file = join(root, result.path!);
  expect(readFileSync(file).length).toBeGreaterThan(0);
  expect(call('createRemove', result.id)).toBe(true);
  expect(existsSync(file)).toBe(false);
  call('createRestore', result.id);
  expect(existsSync(file)).toBe(true);
}, 10_000); // xAI video polls once after a 5 s wait.

it('never silently substitutes another generator, saves bogus media, or forwards keys to another polling host', async () => {
  const load = vi.fn(async () => Response.json({ status_url: 'https://wrong.example/status' }));
  vi.stubGlobal('fetch', load);
  expect(() => studio.generate(root, { kind: 'image', prompt: 'Test', model: 'stale' })).toThrow(/generator/);
  expect(load).not.toHaveBeenCalled();
  for (const kind of ['video', 'song', 'image'] as const) {
    const job = studio.generate(root, { kind, prompt: 'Test' });
    expect((await job.done).status).toBe('failed');
  }
  expect(load).toHaveBeenCalledTimes(3);
});

it('renders a playable WAV from a fixture score when paid keys are unavailable', async () => {
  const local = registerCreativeStudio();
  const song = await local.generate(root, { kind: 'song', prompt: 'Chords', seconds: 5 }).done;
  expect(song.model).toBe('islx-synth');
  expect(readFileSync(join(root, song.path!)).toString('ascii', 0, 4)).toBe('RIFF');
});

it('binds agent cards to their originating chat through the loopback bridge', async () => {
  const bridge = await startBrowserBridge({} as AgentBrowserDriver, studio.generate);
  const address = bridge.forConversation('origin');
  const result = await fetch(address.url, { method: 'POST', headers: { authorization: 'Bearer ' + address.token },
    body: JSON.stringify({ op: 'create', root, create: { kind: 'document', model: 'codex-writer', prompt: 'Report', conversationId: 'other' } }) });
  expect(await result.json()).toMatchObject({ ok: true, item: { by: 'agent', conversationId: 'origin', status: 'done' } });
  bridge.forget('origin');
});

/** Sends one request and returns what the generator was asked. */
async function asked(req: Parameters<typeof studio.generate>[1], keys: readonly string[] = ['openrouter', 'google', 'xai', 'higgsfield']) {
  studio = registerCreativeStudio({ key: (p) => (keys.includes(p) ? 'fixture' : null) });
  for (const f of ['a.png', 'b.png']) writeFileSync(join(root, f), Buffer.from(PNG, 'base64'));
  const sent: { url: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (init.body) sent.push({ url, body: JSON.parse(String(init.body)) });
    if (url.endsWith('/content')) return new Response('....ftypisom');
    if (url.endsWith('/videos/models')) return Response.json({ data: [] });
    if (url.endsWith('/images')) return Response.json({ data: [{ b64_json: PNG }] });
    if (url.includes(':generateContent')) return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG } }] } }] });
    return Response.json({ status: 'completed', unsigned_urls: [OR + '/videos/1/content'] });
  }));
  const result = await studio.generate(root, req).done;
  return { result, sent };
}
const PIC = { type: 'image_url', image_url: { url: 'data:image/png;base64,' + PNG } };

it('sends start and end pictures as the first and last frame', async () => {
  const { result, sent } = await asked({ kind: 'video', prompt: 'A walk', model: 'google/veo-3.1', start: 'a.png', end: 'b.png' });
  expect(result).toMatchObject({ status: 'done', start: 'a.png', end: 'b.png' });
  expect(sent[0]!.body.frame_images).toEqual([{ ...PIC, frame_type: 'first_frame' }, { ...PIC, frame_type: 'last_frame' }]);
  expect(sent[0]!.body.input_references).toBeUndefined();
});
it('sends references for video and for images, and says they are only for style', async () => {
  const video = await asked({ kind: 'video', prompt: 'A walk', model: 'google/veo-3.1', references: ['a.png', 'b.png'] });
  expect(video.sent[0]!.body.input_references).toEqual([PIC, PIC]);
  const image = await asked({ kind: 'image', prompt: 'A cup', model: 'openai/gpt-image-2.6-sunburst', references: ['a.png'] });
  expect(image.sent[0]!.body).toMatchObject({ input_references: [PIC], prompt: expect.stringMatching(/style.*A cup/s) });
  const gemini = await asked({ kind: 'image', prompt: 'A cup', model: 'gemini-nano-banana-3', references: ['a.png', 'b.png'] });
  expect(gemini.sent[0]!.body.contents[0].parts).toHaveLength(3);
  expect(gemini.result.prompt).toBe('A cup');
});
it('runs Grok video with pictures on OpenRouter, and asks for that key when it is missing', async () => {
  const { sent } = await asked({ kind: 'video', prompt: 'A walk', model: 'grok-imagine-video-1.5', start: 'a.png' });
  expect(sent[0]).toMatchObject({ url: OR + '/videos', body: { model: 'x-ai/grok-imagine-video-1.5' } });
  const { result } = await asked({ kind: 'video', prompt: 'A walk', model: 'grok-imagine-video-1.5', start: 'a.png' }, ['xai']);
  expect(result).toMatchObject({ status: 'failed', error: expect.stringContaining('OpenRouter key') });
});
it('refuses picture requests that cannot work before anything is spent', async () => {
  const no = (req: object, why: string) => expect(() => studio.generate(root, { kind: 'video', prompt: 'A walk', model: 'google/veo-3.1', ...req } as never)).toThrow(why);
  writeFileSync(join(root, 'a.png'), Buffer.from(PNG, 'base64'));
  no({ start: '../a.png' }, 'inside the project');
  no({ start: 'missing.png' }, 'inside the project');
  no({ start: 'a.png', references: ['a.png'] }, 'not both');
  no({ end: 'a.png', model: 'runway/gen-4.5' }, 'end picture');
  no({ start: 'a.png', model: 'kling-video/v2.6/pro/text-to-video' }, 'start picture');
  no({ references: Array(7).fill('a.png') }, '6 references');
  expect(call('createBoard')).toEqual([]);
});

it('draws a new still in the style of the references on the ChatGPT plan, instead of showing them as the video', async () => {
  for (const f of ['a.png', 'b.png']) writeFileSync(join(root, f), Buffer.from(PNG, 'base64'));
  Object.assign(plan, { prompts: [], pictures: [], lent: [] });
  await studio.generate(root, { kind: 'video', prompt: 'A walk', model: 'islx-motion', references: ['a.png', 'b.png'] }).done;
  expect(plan.pictures).toEqual([['out.png']]);
  expect(plan.prompts[0]).toMatch(/style.*A walk/s);
  expect(plan.lent[0]).toEqual(['reference-1.png', 'reference-2.png']);
  await studio.generate(root, { kind: 'video', prompt: 'A walk', model: 'islx-motion', start: 'a.png', end: 'b.png' }).done;
  expect(plan.pictures[1]).toEqual(['a.png', 'b.png']);
});
it('hands an agent every option the Canvas asks it for', async () => {
  writeFileSync(join(root, 'a.png'), Buffer.from(PNG, 'base64'));
  const seen: unknown[] = [];
  const bridge = await startBrowserBridge({} as AgentBrowserDriver, (r, req) => { seen.push(req); return studio.generate(r, req); });
  const { url, token } = bridge.forConversation('styled');
  await createTool({ kind: 'image', prompt: 'A cup', model: 'codex-image', references: ['a.png'] }, root, { ISLX_BROWSER_BRIDGE: url, ISLX_BROWSER_TOKEN: token });
  expect(seen[0]).toMatchObject({ references: ['a.png'] });
  await createTool({ kind: 'voice', prompt: 'Hello', voice: 'ara' }, root, { ISLX_BROWSER_BRIDGE: url, ISLX_BROWSER_TOKEN: token });
  expect(seen[1]).toMatchObject({ voice: 'ara' });
  bridge.forget('styled');
});
it('renders motion clips one at a time: each is recorded as it plays', async () => {
  writeFileSync(join(root, 'still.png'), 'still');
  plan.most = 0;
  const jobs = [1, 2, 3].map(() => studio.generate(root, { kind: 'video', prompt: 'Steam rises', model: 'islx-motion', start: 'still.png', seconds: 5 }));
  expect((await Promise.all(jobs.map((j) => j.done))).map((i) => i.status)).toEqual(['done', 'done', 'done']);
  expect(plan.most).toBe(1);
});

it('returns HTTP 400 instead of throwing URIError on malformed percent-encoding in islx-media://', async () => {
  expect(proto.handler).toBeTypeOf('function');
  const res = await proto.handler!(new Request('islx-media://file/%E0%A4%A'));
  expect(res.status).toBe(400);
});

it('opens a directed site index.html in the browser or reveals it in Finder via createOpen', async () => {
  shellMock.openPath.mockClear();
  shellMock.showItemInFolder.mockClear();
  const siteDir = join(root, '.islx', 'creative', 'create', 'site-abc');
  const indexHtml = join(siteDir, 'index.html');
  mkdirSync(siteDir, { recursive: true });
  writeFileSync(indexHtml, '<!doctype html><h1>Site</h1>');
  writeFileSync(join(root, '.islx', 'creative', 'create', 'board.json'), JSON.stringify([
    { id: 'site-abc', kind: 'site', prompt: 'Landing page', model: 'islx-taste', by: 'you', status: 'done', createdAt: 1000, path: '.islx/creative/create/site-abc/index.html' },
  ]));
  expect(await call('createOpen', 'site-abc', 'open')).toBe(true);
  expect(shellMock.openPath).toHaveBeenCalledWith(indexHtml);
  expect(await call('createOpen', 'site-abc', 'reveal')).toBe(true);
  expect(shellMock.showItemInFolder).toHaveBeenCalledWith(indexHtml);
});
