import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerCreativeStudio, type CreateItem } from '../electron/creative-studio';
import {
  GEN, MOTION_MODEL, MOTION_STYLES, motionPrompt, motionSeconds, motionWords, readMotion, restyle, setMotionWord, styleOf, toCart, withSeconds, type MotionRecipe,
} from '../shared/motion';
import { landShot } from '../src/workspace-product/v4/scenes';

const handlers = vi.hoisted(() => new Map<string, Function>());
const agent = vi.hoisted(() => ({ answer: '' as string, asked: [] as string[], hold: null as Promise<void> | null }));
const recorded = vi.hoisted(() => [] as unknown[]);
vi.mock('electron', () => ({
  ipcMain: { removeHandler: vi.fn(), handle: (name: string, fn: Function) => handlers.set(name, fn) },
  session: { defaultSession: { setDisplayMediaRequestHandler: vi.fn() } },
  protocol: { handle: vi.fn() }, BrowserWindow: class {}, net: {},
}));
vi.mock('../electron/creative-subscription', () => ({
  askSignedInAgent: async (prompt: string, accept: (text: string) => unknown) => {
    agent.asked.push(prompt);
    await agent.hold;
    const found = accept(agent.answer);
    if (!found) throw new Error('Your agents did not answer. Try again in a minute.');
    return found;
  },
}));
vi.mock('../electron/creative-motion', () => ({ renderMotionGraphic: async (recipe: unknown) => { recorded.push(recipe); return Buffer.from('clip'); } }));

const palette = { bg: '#101012', ink: '#efece4', accent: '#ff6b4a', dim: '#5a5a62' };
const launch = {
  palette, bpm: 120, seed: 7, transition: { type: 'wipe', dur: 0.8 },
  shots: [
    { layer: 'swarm', dur: 4, params: { keys: [{ t: 0, shape: 'warp' }, { t: 1, shape: 'word', text: 'LAUNCH' }], n: 2400 } },
    { layer: 'type', dur: 6, params: { script: [{ t: 0.4, dur: 2, text: 'FRIDAY', fx: 'slam', bg: '#ff7a1a' }, { t: 3, text: 'be there', fx: 'line' }] } },
  ],
};
const read = (raw: unknown, seconds = 10) => readMotion(raw, seconds, '16:9');
const one = (layer: string, params: object, dur = 10) => ({ ...launch, shots: [{ layer, dur, params }] });

/** A canvas that draws nothing and notices any coordinate that is not a number. */
function stub(bad: string[]) {
  return function make(width: number, height: number): any {
    const cv: any = { width, height };
    const g = new Proxy({ canvas: cv } as any, {
      get(o, k: string) {
        if (k in o) return o[k];
        if (k === 'measureText') return (s: string) => ({ width: String(s).length * 7 });
        if (k === 'createImageData') return (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
        if (k === 'getImageData') return (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) });
        return (...a: unknown[]) => { if (a.some((n) => typeof n === 'number' && !Number.isFinite(n))) bad.push(k); return { addColorStop() {} }; };
      },
      set(o, k: string, v) { o[k] = v; return true; },
    });
    cv.getContext = () => g;
    return cv;
  };
}
/** Plays a recipe the way the preview and the recorder do. */
function play(recipe: MotionRecipe): string[] {
  const bad: string[] = [];
  const make = stub(bad);
  const stage = GEN.stage(make(320, 180), toCart(recipe), { makeCanvas: make });
  const end = motionSeconds(recipe);
  for (const part of [0, 0.1, 0.35, 0.6, 0.85, 0.999]) stage.renderAt(end * part * recipe.speed);
  return bad;
}

describe('reading a motion recipe', () => {
  it('takes an answer with or without a fence, and keeps what it says', () => {
    const recipe = read(`Here:\n\`\`\`json\n${JSON.stringify(launch)}\n\`\`\``)!;
    expect(recipe).toMatchObject({ aspect: '16:9', speed: 1, seed: 7, bpm: 120, palette, transition: { type: 'wipe', dur: 0.8 } });
    expect(recipe.shots.map((s) => [s.layer, s.dur])).toEqual([['swarm', 4], ['type', 6]]);
    expect(motionWords(recipe).map((w) => w.text)).toEqual(['LAUNCH', 'FRIDAY', 'be there']);
    expect(read(recipe)).toEqual(recipe);
  });
  it.each([
    ['no recipe', 'Sorry, I cannot help with that.'],
    ['no shots', { ...launch, shots: [] }],
    ['a style that does not exist', one('hologram', {})],
    ['a style that does not exist under words', one('stack', { layers: [{ layer: 'hologram' }, { layer: 'type', params: { script: [{ t: 0, text: 'HI' }] } }] })],
    ['more shots than fit', { ...launch, shots: Array.from({ length: 6 }, () => ({ layer: 'contour', dur: 1, params: {} })) }],
    ["the engine's placeholder words", one('swarm', {})],
    ["the engine's placeholder word", one('dust', { mode: 'explode' })],
    ['big words with nothing to say', one('type', { script: [] })],
    ['letters with nothing to say', one('letters', { script: [{ t: 0, text: ' ' }] })],
    ['an army with no letters', one('army', { formation: 'wave' })],
  ])('refuses %s', (_why, raw) => { expect(read(raw)).toBeNull(); });
  it('holds every number to the range of its knob, and drops what is not a knob', () => {
    const { params } = read(one('contour', { cols: 1e9, levels: -4, speed: 'fast', trail: null, font: 'Evil', onload: 'x' }))!.shots[0]!;
    expect(params).toEqual({ cols: 240, levels: 3 });
  });
  it('drops a font, a bad color and an unknown effect, and knows color and effect names', () => {
    const { params } = read(one('type', { script: [{ t: -3, text: 'HI', fx: 'shout', color: 'gold', bg: 'url(x)', font: 'Evil' }, { t: Infinity, text: 'YOU', fx: 'melt?' }] }))!.shots[0]!;
    expect(params.script).toEqual([{ t: 0, text: 'HI', fx: 'slam', color: '#d4a017' }, { t: 0, text: 'YOU' }]);
  });
  it('uses the standard colors when some are missing or wrong', () => {
    expect(read({ ...launch, palette: { bg: 'red', ink: '#fff' } })!.palette).toEqual({ ...palette, ink: '#ffffff' });
  });
  it('fits the shots to the length asked for, words included', () => {
    const recipe = read(launch, 5)!;
    expect(recipe.shots.map((s) => s.dur)).toEqual([2, 3]);
    expect(recipe.shots[1]!.params.script).toMatchObject([{ t: 0.2, dur: 1 }, { t: 1.5 }]);
  });
  it('asks for the idea, the length and only what it can read', () => {
    const text = motionPrompt('A "big" sale', 15, '9:16');
    expect(text).toContain('"A \\"big\\" sale"');
    expect(text).toMatch(/15 second[\s\S]*9:16/);
    for (const layer of Object.keys(GEN.layers)) expect(text).toContain(layer);
  });
});

describe('changing a clip without asking again', () => {
  const recipe = read(launch)!;
  it('changes one word and leaves the rest', () => {
    const second = motionWords(recipe)[1]!;
    const next = setMotionWord(recipe, second.path, 'MONDAY');
    expect(motionWords(next).map((w) => w.text)).toEqual(['LAUNCH', 'MONDAY', 'be there']);
    expect(motionWords(recipe)[1]!.text).toBe('FRIDAY');
    expect(next.shots[1]!.params.script).toMatchObject([{ t: 0.4, dur: 2, bg: '#ff7a1a' }, {}]);
  });
  it.each(MOTION_STYLES.map((s) => s.id))('keeps the words in the %s style, and plays', (id) => {
    const shot = restyle(recipe.shots[1]!, id, ['FRIDAY', 'be there']);
    const next: MotionRecipe = { ...recipe, shots: [recipe.shots[0]!, shot] };
    expect(styleOf(shot)).toBe(id);
    expect(motionWords(next).map((w) => w.text).join()).toMatch(/LAUNCH.*FRIDAY/);
    expect(readMotion(next)).toEqual(next);
    expect(play(next)).toEqual([]);
  });
  it.each(MOTION_STYLES.filter((s) => !s.needsWords).map((s) => s.id))('gives a shot without words the %s style and adds none', (id) => {
    const next: MotionRecipe = { ...recipe, shots: [restyle({ layer: 'contour', dur: 10, params: {} }, id, [])] };
    expect(motionWords(next)).toEqual([]);
    expect(readMotion(next)).toEqual(next);
  });
  it('changes the length with the words in step', () => {
    const next = withSeconds(recipe, 30);
    expect(motionSeconds(next)).toBe(30);
    expect(next.shots.map((s) => s.dur)).toEqual([12, 18]);
    expect(next.shots[1]!.params.script).toMatchObject([{ t: 1.2, dur: 6 }, { t: 9 }]);
  });
});

describe('playing a recipe', () => {
  const recipe = read(launch)!;
  it('starts at the start and never runs into the first shot again', () => {
    const cart = toCart(recipe);
    const make = stub([]);
    const stage = GEN.stage(make(320, 180), cart, { makeCanvas: make });
    stage.renderAt(0);
    expect(stage.info()).toMatchObject({ shot: 0, local: 0, total: 10 });
    stage.renderAt(9.99);
    expect(stage.info()).toMatchObject({ shot: 1, transition: -1 });
    expect(cart.hud).toBe(false);
  });
  it('moves faster while words still arrive on time', () => {
    const cart = toCart({ ...recipe, speed: 2 });
    expect(cart.shots.map((s) => s.dur)).toEqual([8, 12]);
    expect(cart.shots[1]!.params.script).toMatchObject([{ t: 0.8, dur: 4 }, { t: 6 }]);
  });
});

describe('a motion clip on the board', () => {
  let root: string;
  const call = (name: string, ...args: unknown[]) => handlers.get('islx:' + name)!(null, root, ...args);
  const item = (id: string) => (call('createBoard') as CreateItem[]).find((i) => i.id === id)!;
  const settled = async (id: string) => { await vi.waitFor(() => { expect(item(id).status).not.toBe('running'); }, { interval: 2 }); return item(id); };
  const ask = (more: object = {}) => call('createGenerate', { kind: 'video', model: MOTION_MODEL, prompt: 'Launch on Friday', aspect: '9:16', seconds: 10, ...more }) as CreateItem;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'motion-clip-'));
    Object.assign(agent, { answer: JSON.stringify(launch), asked: [], hold: null });
    recorded.length = 0;
    registerCreativeStudio({ key: () => 'fixture' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('nothing paid may be called'); }));
  });
  afterEach(() => { vi.unstubAllGlobals(); rmSync(root, { recursive: true, force: true }); });

  it('is written by a signed-in agent, recorded here, and keeps its recipe', async () => {
    const done = await settled(ask().id);
    expect(done).toMatchObject({ status: 'done', kind: 'video', model: MOTION_MODEL });
    expect(done.motion).toMatchObject({ aspect: '9:16', shots: [{ layer: 'swarm' }, { layer: 'type' }] });
    expect(recorded).toEqual([done.motion]);
    expect(existsSync(join(root, done.path!))).toBe(true);
    expect(agent.asked).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('is made again from a changed recipe without asking anyone', async () => {
    const recipe = readMotion(launch, 5, '1:1')!;
    const done = await settled(ask({ motion: recipe }).id);
    expect(done).toMatchObject({ status: 'done', aspect: '1:1', seconds: 5, motion: recipe });
    expect(agent.asked).toEqual([]);
  });
  it('refuses a recipe it cannot read, and a recipe for another generator', () => {
    expect(() => ask({ motion: { shots: 'x' } })).toThrow(/motion/i);
    expect(() => ask({ motion: launch, model: 'islx-motion' })).toThrow(/motion/i);
    expect(call('createBoard')).toEqual([]);
  });
  it('says why when no agent wrote one, and records nothing', async () => {
    agent.answer = 'no';
    expect(await settled(ask().id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/did not answer/) });
    expect(recorded).toEqual([]);
  });
  it('records nothing after it is stopped', async () => {
    let go!: () => void; agent.hold = new Promise((r) => { go = r; });
    const { id } = ask();
    call('createCancel', id); go();
    await new Promise((r) => setTimeout(r, 20));
    expect(item(id)).toMatchObject({ status: 'failed', error: 'Cancelled.' });
    expect(recorded).toEqual([]);
  });
});

it('takes the place of the clip it changes, with its new recipe', () => {
  const before = { id: 'a', path: 'old.webm', kind: 'video', start: 1, end: 4, sourceDuration: 5, title: 'Hi', motion: { seed: 1 } };
  const after = { id: 'b', path: 'new.webm', kind: 'video', start: 0, end: 10, sourceDuration: 10, motion: { seed: 2 } };
  const { clips } = landShot({ clips: [before], making: [{ id: 'b', prompt: 'x', replaces: 'a' }] }, 'b', after as typeof before);
  expect(clips).toEqual([{ id: 'a', path: 'new.webm', kind: 'video', start: 0, end: 10, sourceDuration: 10, title: 'Hi', motion: { seed: 2 } }]);
});
it('keeps the trim of a clip made again at the same length', () => {
  const before = { id: 'a', path: 'old.webm', kind: 'video', start: 1, end: 4, sourceDuration: 5, motion: { seed: 1 } };
  const after = { id: 'b', path: 'new.webm', kind: 'video', start: 0, end: 5.1, sourceDuration: 5.1, motion: { seed: 2 } };
  expect(landShot({ clips: [before], making: [{ id: 'b', prompt: 'x', replaces: 'a' }] }, 'b', after).clips[0]).toMatchObject({ start: 1, end: 4, motion: { seed: 2 } });
});
