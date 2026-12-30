import { describe, expect, it } from 'vitest';
import {
  TITLE_BLOCKS, applyChanges, captionLayers, clipAt, clipBegins, filmLength, follow, freeRow, landSound, placeAt, readChanges, readEdit, snapTo, soundAt, speechParts, splitAt, toggleKey, trimAt, pickTake,
  type Clip, type CreativeEdit, type Layer, type Sound,
} from '../shared/film-edit';
import { dismissShot, landShot, shotStrip } from '../src/workspace-product/v4/scenes';

const clip = (id: string, seconds: number, more: Partial<Clip> = {}): Clip => ({ id, path: `${id}.mp4`, kind: 'video', start: 0, end: seconds, sourceDuration: seconds, ...more });
const layer = (id: string, at: number, seconds: number, more: Partial<Layer> = {}): Layer => ({ id, kind: 'text', text: id, row: 0, at, seconds, x: 0.5, y: 0.5, scale: 1, turn: 0, opacity: 1, ...more });
const sound = (id: string, at: number, seconds: number, more: Partial<Sound> = {}): Sound => ({ id, path: `${id}.mp3`, row: 0, at, start: 0, end: seconds, volume: 1, ...more });
const film = (more: Partial<CreativeEdit> = {}): CreativeEdit => ({ version: 1, clips: [clip('a', 4), clip('b', 6)], music: null, layers: [], sounds: [], ...more });
let n = 0;
const uid = () => `new${(n += 1)}`;

describe('a film saved before layers and sound tracks', () => {
  it('keeps its captions and its music', () => {
    const e = readEdit({ version: 1, clips: [clip('a', 4), { ...clip('b', 6), title: 'Open Monday', titlePos: 'top' }], music: { path: 'song.mp3', volume: 0.6 } });
    expect(e.layers).toMatchObject([{ kind: 'text', text: 'Open Monday', at: 4, seconds: 6 }]);
    expect(e.layers[0]!.y).toBeLessThan(0.3);
    expect(e.clips[1]).not.toHaveProperty('title');
    expect(e.sounds).toMatchObject([{ path: 'song.mp3', volume: 0.6, at: 0, loop: true }]);
    expect(e.music).toBeNull();
    // Reading it again adds nothing.
    expect(readEdit(JSON.parse(JSON.stringify(e)))).toEqual(e);
  });
  it('drops what it cannot play and holds numbers to their range', () => {
    const e = readEdit({ clips: [{ id: 'x' }, clip('a', 4, { speed: 900, zoom: -3 } as Partial<Clip>)], layers: [layer('t', -5, 1e9, { scale: 1e6, opacity: 7 }), { id: 'q', kind: 'script' }, null], sounds: [sound('s', 1, 3, { volume: 50 }), { path: 3 }] });
    expect(e.clips).toHaveLength(1);
    expect(e.clips[0]!.speed).toBeLessThanOrEqual(4);
    expect(e.clips[0]!.zoom).toBeGreaterThanOrEqual(1);
    expect(e.layers).toHaveLength(1);
    expect(e.layers[0]).toMatchObject({ at: 0, opacity: 1 });
    expect(e.layers[0]!.scale).toBeLessThanOrEqual(20);
    expect(e.sounds).toHaveLength(1);
    expect(e.sounds[0]!.volume).toBeLessThanOrEqual(2);
  });
});

describe('time in the film', () => {
  it('knows where clips begin at their speeds, and lasts as long as its longest picture', () => {
    const e = film({ clips: [clip('a', 4, { speed: 2 }), clip('b', 6)] });
    expect(clipBegins(e.clips)).toEqual([0, 2]);
    expect(clipAt(e.clips, 3)).toMatchObject({ index: 1, offset: 1 });
    expect(filmLength(e)).toBe(8);
    expect(filmLength({ ...e, layers: [layer('t', 7, 5)] })).toBe(12);
    // Music running past the end does not make the film longer.
    expect(filmLength({ ...e, sounds: [sound('s', 0, 60)] })).toBe(8);
  });
  it('moves titles and voices with the clip under them, and leaves music from the start alone', () => {
    const before = film({ layers: [layer('onA', 1, 2), layer('onB', 5, 2)], sounds: [sound('music', 0, 20), sound('voice', 4.5, 2)] });
    const swapped = follow(before, { ...before, clips: [before.clips[1]!, before.clips[0]!] });
    expect(swapped.layers.map((l) => [l.id, l.at])).toEqual([['onA', 7], ['onB', 1]]);
    expect(swapped.sounds.map((s) => [s.id, s.at])).toEqual([['music', 0], ['voice', 0.5]]);
  });
  it('takes the titles of a removed clip with it, but never a sound', () => {
    const before = film({ layers: [layer('onA', 1, 2), layer('long', 1, 8), layer('onB', 5, 2)], sounds: [sound('voice', 1, 2)] });
    const after = follow(before, { ...before, clips: [before.clips[1]!] });
    expect(after.layers.map((l) => [l.id, l.at])).toEqual([['long', 0], ['onB', 1]]);
    expect(after.sounds).toHaveLength(1);
  });
  it('snaps to the nearest point close by', () => {
    expect(snapTo(3.93, [0, 4, 10], 0.1)).toBe(4);
    expect(snapTo(3.8, [0, 4, 10], 0.1)).toBe(3.8);
  });
  it('gives a new title a row of its own when another is there', () => {
    expect(freeRow([layer('x', 0, 5)], 2, 2)).toBe(1);
    expect(freeRow([layer('x', 0, 5)], 5, 2)).toBe(0);
  });
});

describe('cutting', () => {
  it('splits a clip at its own speed', () => {
    const e = splitAt(film({ clips: [clip('a', 4, { speed: 2, transition: 'fade' }), clip('b', 6)] }), 1, null, uid);
    expect(e.clips.map((c) => [c.start, c.end])).toEqual([[0, 2], [2, 4], [0, 6]]);
    expect(e.clips[0]!.transition).toBe('fade');
    expect(e.clips[1]!.transition).toBe('none');
  });
  it('splits the chosen title or sound instead of the clip', () => {
    const e = splitAt(film({ layers: [layer('t', 1, 4, { keys: [{ at: 0, x: 0, y: 0.5, scale: 1, turn: 0, opacity: 1 }, { at: 4, x: 1, y: 0.5, scale: 1, turn: 0, opacity: 1 }] })] }), 3, 't', uid);
    expect(e.clips).toHaveLength(2);
    expect(e.layers.map((l) => [l.at, l.seconds])).toEqual([[1, 2], [3, 2]]);
    // It is where it was at the cut.
    expect(placeAt(e.layers[0]!, 2).x).toBeCloseTo(0.5, 1);
    expect(placeAt(e.layers[1]!, 0).x).toBeCloseTo(0.5, 1);
    const s = splitAt(film({ sounds: [sound('s', 1, 4, { start: 2, end: 6, fadeIn: 1, fadeOut: 1 })] }), 3, 's', uid);
    expect(s.sounds.map((x) => [x.at, x.start, x.end, x.fadeIn ?? 0, x.fadeOut ?? 0])).toEqual([[1, 2, 4, 1, 0], [3, 4, 6, 0, 1]]);
  });
  it('does nothing at the very edge', () => {
    const e = film();
    expect(splitAt(e, 4, null, uid)).toBe(e);
    expect(splitAt(e, 0.02, null, uid)).toBe(e);
  });
  it('trims to the playhead from either side', () => {
    expect(trimAt(film(), 1, null, 'start').clips[0]).toMatchObject({ start: 1, end: 4 });
    expect(trimAt(film(), 1, null, 'end').clips[0]).toMatchObject({ start: 0, end: 1 });
    expect(trimAt(film({ layers: [layer('t', 1, 4)] }), 2, 't', 'start').layers[0]).toMatchObject({ at: 2, seconds: 3 });
  });
});

describe('movement', () => {
  it('goes from one keyframe to the next and holds outside them', () => {
    const l = layer('t', 0, 4, { keys: [{ at: 1, x: 0, y: 0.5, scale: 1, turn: 0, opacity: 0, ease: 'linear' }, { at: 3, x: 1, y: 0.5, scale: 3, turn: 90, opacity: 1 }] });
    expect(placeAt(l, 0)).toMatchObject({ x: 0, opacity: 0 });
    expect(placeAt(l, 2)).toMatchObject({ x: 0.5, scale: 2, turn: 45, opacity: 0.5 });
    expect(placeAt(l, 9)).toMatchObject({ x: 1, scale: 3 });
  });
  it('stays put without keyframes', () => expect(placeAt(layer('t', 0, 4, { x: 0.2 }), 2)).toMatchObject({ x: 0.2, scale: 1 }));
  it('adds a keyframe where the layer is now, and keeps the layer there when the last one goes', () => {
    const one = toggleKey(layer('t', 0, 4, { x: 0.2 }), 1);
    expect(one.keys).toMatchObject([{ at: 1, x: 0.2 }]);
    const two = toggleKey({ ...one, keys: [...one.keys!, { ...one.keys![0]!, at: 3, x: 0.6 }] }, 1.02);
    expect(two.keys).toMatchObject([{ at: 3, x: 0.6 }]);
    const none = toggleKey(two, 3);
    expect(none.keys).toBeUndefined();
    expect(none.x).toBe(0.6);
  });
  it('has title blocks that all read back as they were made', () => {
    expect(TITLE_BLOCKS.length).toBeGreaterThanOrEqual(10);
    for (const b of TITLE_BLOCKS) {
      const layers = b.make({ at: 2, seconds: 4, accent: '#1bbfe3', film: 12 }).map((l, i) => ({ ...l, id: `${b.id}${i}`, row: i }));
      expect(layers.length, b.id).toBeGreaterThan(0);
      expect(readEdit({ clips: [], layers }).layers, b.id).toEqual(layers);
    }
  });
});

describe('sound', () => {
  it('fades, repeats inside its trim, and is silent outside', () => {
    const s = sound('s', 2, 4, { start: 1, end: 5, volume: 0.8, fadeIn: 1, fadeOut: 2 });
    expect(soundAt(s, 1, 20)).toBeNull();
    expect(soundAt(s, 2.5, 20)).toEqual({ from: 1.5, volume: 0.4 });
    expect(soundAt(s, 5, 20)!.volume).toBeCloseTo(0.4);
    expect(soundAt(s, 6.1, 20)).toBeNull();
    const loop = sound('m', 0, 4, { start: 1, end: 5, loop: true, fadeOut: 2 });
    expect(soundAt(loop, 9, 20)).toEqual({ from: 2, volume: 1 });
    // A repeating sound fades at the end of the film.
    expect(soundAt(loop, 19, 20)!.volume).toBeCloseTo(0.5);
  });
  it('finds where people talk and writes captions at those times', () => {
    const rate = 16_000;
    const pcm = new Int16Array(rate * 5);
    for (const [from, to] of [[0.5, 1.6], [2.6, 4]] as const) for (let i = from * rate; i < to * rate; i += 1) pcm[i] = Math.round(6000 * Math.sin(i / 8));
    const parts = speechParts(pcm);
    expect(parts).toHaveLength(2);
    expect(parts[0]!.from).toBeCloseTo(0.4, 0);
    expect(parts[1]!.to).toBeCloseTo(4.1, 0);
    const made = captionLayers([{ at: 1, seconds: 4, text: 'We fix bikes the same day and we are open every single day of the week' }, { at: 6, seconds: 1, text: ' ' }], uid, 3);
    expect(made.length).toBe(2);
    expect(made.every((l) => l.caption && l.row === 3)).toBe(true);
    expect(made[0]!.at).toBe(1);
    expect(made[1]!.at + made[1]!.seconds).toBeCloseTo(5);
    expect(made.map((l) => l.text).join(' ')).toBe('We fix bikes the same day and we are open every single day of the week');
  });
  it('lands a finished song where it was asked for, and is not a shot', () => {
    const e = film({ making: [{ id: 'g1', prompt: 'calm', sound: { at: 3 } }] });
    expect(shotStrip(e).map((t) => t.id)).toEqual(['a', 'b']);
    const done = landSound(e, 'g1', { path: 'g1.mp3', seconds: 12 });
    expect(done.sounds).toMatchObject([{ id: 'g1', path: 'g1.mp3', at: 3, start: 0, end: 12 }]);
    expect(done.making).toEqual([]);
    expect(landSound(done, 'g1', { path: 'g1.mp3', seconds: 12 })).toBe(done);
  });
});

describe('takes', () => {
  const making = [{ id: 'g1', prompt: 'a dog', after: 'b', takes: 'g1' }, { id: 'g2', prompt: 'a dog', after: 'b', takes: 'g1' }];
  it('several takes of one shot are one clip, whichever is ready first', () => {
    let e = film({ making });
    expect(shotStrip(e).map((t) => t.id)).toEqual(['a', 'b', 'g1']);
    e = landShot(e, 'g2', clip('g2', 5));
    expect(shotStrip(e).map((t) => t.id)).toEqual(['a', 'b', 'g2']);
    e = landShot(e, 'g1', clip('g1', 8));
    expect(e.clips.map((c) => c.id)).toEqual(['a', 'b', 'g2']);
    expect(e.clips[2]!.takes!.map((t) => t.path)).toEqual(['g2.mp4', 'g1.mp4']);
    expect(e.making).toEqual([]);
  });
  it('switches take and keeps what was set on the clip', () => {
    let e = film({ clips: [clip('c', 5, { filter: 'noir', takes: [{ path: 'c.mp4', kind: 'video', seconds: 5 }, { path: 'd.mp4', kind: 'video', seconds: 8 }] })] });
    e = pickTake(e, 'c', 'd.mp4');
    expect(e.clips[0]).toMatchObject({ id: 'c', path: 'd.mp4', start: 0, end: 8, sourceDuration: 8, filter: 'noir' });
    expect(e.clips[0]!.takes).toHaveLength(2);
  });
  it('a failed take that is dismissed leaves the other', () => {
    expect(shotStrip(dismissShot(film({ making }), 'g1')).map((t) => t.id)).toEqual(['a', 'b', 'g2']);
  });
});

describe('changing the film by typing', () => {
  const e = film({ layers: [layer('t', 1, 2)], sounds: [sound('s', 0, 9)] });
  const read = (changes: unknown[], say = 'Done.') => readChanges(`Sure:\n\`\`\`json\n${JSON.stringify({ say, changes })}\n\`\`\``);
  it('does what was asked', () => {
    const { edit, done } = applyChanges(e, read([
      { do: 'clip', id: 'a', set: { speed: 2, filter: 'noir', brightness: 120, transition: 'fade' } },
      { do: 'order', ids: ['b', 'a'] },
      { do: 'text', set: { text: 'Open Monday', at: 0, seconds: 3, y: 0.8, in: 'rise' } },
      { do: 'layer', id: 't', set: { color: '#ff0000' } },
      { do: 'sound', id: 's', set: { volume: 0.3, fadeOut: 2 } },
      { do: 'film', set: { shape: '9:16' } },
    ])!.changes, uid);
    expect(done).toBe(6);
    expect(edit.clips.map((c) => c.id)).toEqual(['b', 'a']);
    expect(edit.clips[1]).toMatchObject({ speed: 2, filter: 'noir', adjust: { brightness: 120 } });
    expect(edit.layers.find((l) => l.text === 'Open Monday')).toMatchObject({ at: 0, seconds: 3, in: 'rise' });
    expect(edit.layers.find((l) => l.id === 't')!.color).toBe('#ff0000');
    expect(edit.sounds[0]).toMatchObject({ volume: 0.3, fadeOut: 2 });
    expect(edit.shape).toBe('9:16');
  });
  it('cannot point the film at another file, lose clips by reordering, or invent things', () => {
    const { edit, done } = applyChanges(e, read([
      { do: 'clip', id: 'a', set: { path: '../../secret.mp4', id: 'z', start: -4, end: 900 } },
      { do: 'order', ids: ['b'] }, { do: 'remove', id: 'nope' }, { do: 'clip', id: 'nope', set: { speed: 2 } }, { do: 'format', disk: true },
    ])!.changes, uid);
    expect(edit.clips.map((c) => [c.id, c.path, c.start, c.end])).toEqual([['a', 'a.mp4', 0, 4], ['b', 'b.mp4', 0, 6]]);
    expect(done).toBe(0);
  });
  it('only suggests a new shot; making one stays a press', () => {
    const got = read([{ do: 'shot', prompt: 'A bell rings above the door' }])!;
    expect(got.shot).toBe('A bell rings above the door');
    expect(applyChanges(e, got.changes, uid).edit).toBe(e);
  });
  it('is no answer when it cannot be read', () => {
    expect(readChanges('I cannot do that')).toBeNull();
    expect(readChanges('{"say": 4}')).toBeNull();
    expect(readChanges('{"say":"There is no music in it.","changes":[]}')).toMatchObject({ say: 'There is no music in it.', changes: [] });
  });
});
