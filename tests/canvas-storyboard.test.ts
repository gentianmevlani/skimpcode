import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerCreativeStudio, type CreateItem } from '../electron/creative-studio';
import { filmPrompt, readFilm } from '../shared/storyboard';

const handlers = vi.hoisted(() => new Map<string, Function>());
const codex = vi.hoisted(() => ({
  answer: '' as string, hold: null as Promise<void> | null,
  drawn: [] as { prompt: string; files: string[] }[], now: 0, most: 0, fail: '' as string,
}));
vi.mock('electron', () => ({
  ipcMain: { removeHandler: vi.fn(), handle: (name: string, fn: Function) => handlers.set(name, fn) },
  session: { defaultSession: { setDisplayMediaRequestHandler: vi.fn() } },
  protocol: { handle: vi.fn() }, BrowserWindow: class {}, net: {},
}));
vi.mock('../electron/creative-subscription', () => ({
  askSignedInAgent: async (_prompt: string, accept: (text: string) => unknown) => {
    await codex.hold;
    const found = accept(codex.answer);
    if (!found) throw new Error('Your agents did not answer. Try again in a minute.');
    return found;
  },
  codexImage: async (dir: string, prompt: string) => {
    codex.now += 1; codex.most = Math.max(codex.most, codex.now);
    codex.drawn.push({ prompt, files: readdirSync(dir) });
    await new Promise((r) => setTimeout(r, 5));
    codex.now -= 1;
    if (codex.fail && prompt.includes(codex.fail)) throw new Error('Codex did not save an image.');
    writeFileSync(join(dir, 'out.png'), 'still');
    return join(dir, 'out.png');
  },
}));

const shot = (n: number, more: object = {}) => ({ picture: `Picture ${n}.`, action: `Action ${n}.`, camera: 'push-in', seconds: 5, ...more });
const answer = (shots: object[]) => JSON.stringify({ look: 'Warm light.', shots });

describe('reading a film plan', () => {
  it('takes a plan that fits, fenced or not', () => {
    const text = answer([shot(1), shot(2, { camera: 'crane up', seconds: 9 }), shot(3, { seconds: 4 }), shot(4), shot(5)]);
    const film = readFilm(`Here you go:\n\`\`\`json\n${text}\n\`\`\``, 30)!;
    expect(film.look).toBe('Warm light.');
    expect(film.shots.map((s) => s.seconds)).toEqual([5, 10, 5, 5, 5]);
    expect(film.shots.map((s) => s.camera)).toEqual(['push-in', 'none', 'push-in', 'push-in', 'push-in']);
    expect(readFilm(text, 30)).toEqual(film);
  });
  it.each([
    ['too few shots', answer([shot(1), shot(2)]), 15],
    ['too many shots', answer(Array.from({ length: 9 }, (_, n) => shot(n))), 60],
    ['a shot where nothing happens', answer([shot(1), shot(2, { action: ' ' }), shot(3)]), 15],
    ['the wrong length', answer([shot(1), shot(2), shot(3)]), 60],
    ['no plan at all', 'Sorry, I cannot help with that.', 15],
  ])('refuses %s', (_why, text, seconds) => { expect(readFilm(text, seconds)).toBeNull(); });
  it('asks for the length and the idea', () => {
    expect(filmPrompt('A coffee ad', 30)).toMatch(/30 second[\s\S]*A coffee ad[\s\S]*push-in/);
  });
});

describe('a film drawn as pictures', () => {
  let root: string;
  const call = (name: string, ...args: unknown[]) => handlers.get('islx:' + name)!(null, root, ...args);
  const board = () => call('createBoard') as CreateItem[];
  const item = (id: string) => board().find((i) => i.id === id)!;
  const settled = async (id: string) => {
    await vi.waitFor(() => { expect(item(id).status).not.toBe('running'); }, { interval: 2 });
    const film = item(id);
    await vi.waitFor(() => { expect((film.film?.shots ?? []).some((s) => item(s).status === 'running')).toBe(false); }, { interval: 2 });
    return { film, shots: (film.film?.shots ?? []).map(item) };
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'storyboard-'));
    Object.assign(codex, { answer: answer([shot(1), shot(2), shot(3)]), hold: null, drawn: [], now: 0, most: 0, fail: '' });
    // Paid keys are saved: a storyboard must still draw on the ChatGPT plan.
    registerCreativeStudio({ key: () => 'fixture' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('nothing paid may be called'); }));
  });
  afterEach(() => { vi.unstubAllGlobals(); rmSync(root, { recursive: true, force: true }); });

  it('draws shot 1 first and matches the others to it, on the ChatGPT plan', async () => {
    const asked = call('createStoryboard', { idea: 'A coffee ad', seconds: 15, aspect: '9:16' }) as CreateItem;
    expect(asked).toMatchObject({ status: 'running', prompt: 'A coffee ad' });
    const { film, shots } = await settled(asked.id);
    expect(film.status).toBe('done');
    expect(shots.map((s) => s.shot)).toEqual([1, 2, 3].map((n) => ({ film: film.id, look: 'Warm light.', aspect: '9:16', picture: `Picture ${n}.`, action: `Action ${n}.`, camera: 'push-in', seconds: 5 })));
    expect(shots.every((s) => s.status === 'done' && s.kind === 'image' && s.model === 'codex-image' && s.aspect === '9:16')).toBe(true);
    expect(codex.drawn[0]!.prompt).toContain('Picture 1. Warm light.');
    expect(codex.drawn[0]!.files).toEqual([]);
    for (const d of codex.drawn.slice(1)) {
      expect(d.files).toEqual(['reference-1.png']);
      expect(d.prompt).toContain('same people');
      expect(d.prompt).not.toContain('Do not copy their subject');
    }
    // A retry needs the picture it was matched to.
    expect(shots[1]).toMatchObject({ same: true, references: [shots[0]!.path] });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("gives the person's own pictures to shot 1, for their style", async () => {
    mkdirSync(join(root, 'pics')); writeFileSync(join(root, 'pics/mood.png'), 'mood');
    const { shots } = await settled(call('createStoryboard', { idea: 'A coffee ad', seconds: 15, references: ['pics/mood.png'] }).id);
    expect(codex.drawn[0]!.prompt).toContain('Do not copy their subject');
    expect(shots[0]!.references).toEqual(['pics/mood.png']);
    expect(shots[1]!.references).toEqual([shots[0]!.path]);
  });
  it('draws three at a time', async () => {
    codex.answer = answer(Array.from({ length: 8 }, (_, n) => shot(n + 1, { seconds: n < 4 ? 10 : 5 })));
    const long = await settled(call('createStoryboard', { idea: 'A long one', seconds: 60 }).id);
    expect(long.shots.map((s) => s.status)).toEqual(Array(8).fill('done'));
    expect(codex.most).toBe(3);
  });
  it('stops the others when shot 1 cannot be drawn', async () => {
    codex.fail = 'Picture 1.';
    const { shots } = await settled(call('createStoryboard', { idea: 'A coffee ad', seconds: 15 }).id);
    expect(shots.map((s) => s.status)).toEqual(['failed', 'failed', 'failed']);
    expect(shots[1]!.error).toMatch(/Retry shot 1/);
    expect(codex.drawn).toHaveLength(1);
  });
  it('draws nothing after it is cancelled while planning', async () => {
    let go!: () => void; codex.hold = new Promise((r) => { go = r; });
    const asked = call('createStoryboard', { idea: 'A coffee ad', seconds: 15 }) as CreateItem;
    call('createCancel', asked.id); go();
    await new Promise((r) => setTimeout(r, 20));
    expect(item(asked.id)).toMatchObject({ status: 'failed', error: 'Cancelled.' });
    expect(board()).toHaveLength(1);
    expect(codex.drawn).toEqual([]);
  });
  it('says why when no agent can plan it', async () => {
    codex.answer = 'no';
    expect((await settled(call('createStoryboard', { idea: 'A coffee ad', seconds: 15 }).id)).film).toMatchObject({ status: 'failed', error: expect.stringMatching(/did not answer/) });
  });
  it('refuses an empty idea, another length and an unknown generator', () => {
    expect(() => call('createStoryboard', { idea: ' ', seconds: 15 })).toThrow(/idea/);
    expect(() => call('createStoryboard', { idea: 'x', seconds: 20 })).toThrow(/15, 30 or 60/);
    expect(() => call('createStoryboard', { idea: 'x', seconds: 15, model: 'stale' })).toThrow(/generator/);
    expect(board()).toEqual([]);
  });
});

describe('what clips cost', () => {
  // OpenRouter's public list on 2026-12-24.
  const listed = [
    { id: 'runway/gen-4.5', supported_durations: [2, 3, 4, 5, 6, 7, 8, 9, 10], supported_resolutions: ['720p'], generate_audio: false, pricing_skus: { cents_per_second_output: '12' } },
    { id: 'minimax/hailuo-3', supported_durations: [5, 6, 7, 8, 9, 10], supported_resolutions: ['2K'], generate_audio: true, pricing_skus: { duration_seconds: '0.13', reference_images: '0.04' } },
    { id: 'x-ai/grok-imagine-video-1.5', supported_durations: [1, 5, 10, 15], supported_resolutions: ['480p', '720p', '1080p'], generate_audio: true, pricing_skus: { cents_per_image_input: '1', cents_per_video_output_second_480p: '8', cents_per_video_output_second_720p: '14', cents_per_video_output_second_1080p: '25' } },
    { id: 'google/veo-3.1', supported_durations: [4, 6, 8], supported_resolutions: ['720p', '1080p', '4K'], generate_audio: true, pricing_skus: { duration_seconds_with_audio: '0.40', duration_seconds_with_audio_4k: '0.60', duration_seconds_without_audio: '0.20', duration_seconds_without_audio_4k: '0.40' } },
    { id: 'bytedance/seedance-2.5', supported_durations: [-1, 4, 5, 10], supported_resolutions: ['1080p'], generate_audio: true, pricing_skus: { video_tokens: '0.0000107', video_tokens_1080p: '0.0000117' } },
  ];
  const price = async (model: string, seconds: number[], list: unknown = listed) => {
    vi.resetModules(); // the list is read once per run of the app
    vi.stubGlobal('fetch', vi.fn(async () => { if (!list) throw new Error('offline'); return Response.json({ data: list }); }));
    (await import('../electron/creative-studio')).registerCreativeStudio({ key: () => 'fixture' });
    return handlers.get('islx:createClipPrice')!(null, model, seconds);
  };
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['runway/gen-4.5', [5, 5, 10], 2.4, [5, 5, 10]],
    ['minimax/hailuo-3', [5], 0.65, [5]],
    ['grok-imagine-video-1.5', [5, 5], 2.52, [5, 5]],
    ['google/veo-3.1', [5, 10], 4.8, [4, 8]],
  ])('adds up %s from the list, at the lengths it really makes', async (model, seconds, total, real) => {
    const p = await price(model, seconds);
    expect(p.total).toBeCloseTo(total, 5);
    expect(p.seconds).toEqual(real);
  });
  it('gives no number when the list has none by the second, or cannot be read', async () => {
    expect((await price('bytedance/seedance-2.5/text-to-video', [5])).total).toBeNull();
    expect((await price('runway/gen-4.5', [5], null)).total).toBeNull();
    expect((await price('runway/gen-4.5', [5], [])).total).toBeNull();
  });
  it('costs nothing on this Mac', async () => {
    expect(await price('islx-motion', [5, 10])).toEqual({ total: 0, seconds: [5, 10] });
  });
});
