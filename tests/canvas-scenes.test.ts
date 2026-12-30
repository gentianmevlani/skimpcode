import { describe, expect, it } from 'vitest';
import { cameraPrompt, dismissShot, expandFilm, landShot, matchFor, shotStrip, type Making } from '../src/workspace-product/v4/scenes';

const clip = (id: string) => ({ id });
const make = (id: string, after?: string): Making => ({ id, prompt: id, ...(after ? { after } : {}) });
const ids = (s: ReturnType<typeof shotStrip>) => s.map((t) => t.id);

describe('shots in the strip', () => {
  it('keeps shots in the order they were asked for, whichever finishes first', () => {
    let edit = { clips: [] as { id: string }[], making: [make('a'), make('b', 'a')] };
    expect(ids(shotStrip(edit))).toEqual(['a', 'b']);
    edit = landShot(edit, 'b', clip('b'));
    expect(ids(shotStrip(edit))).toEqual(['a', 'b']);
    edit = landShot(edit, 'a', clip('a'));
    expect(edit.clips.map((c) => c.id)).toEqual(['a', 'b']);
    expect(edit.making).toEqual([]);
  });
  it('puts an extension right after its clip, not at the end', () => {
    const edit = landShot({ clips: [clip('a'), clip('b')], making: [make('x', 'a')] }, 'x', clip('x'));
    expect(edit.clips.map((c) => c.id)).toEqual(['a', 'x', 'b']);
  });
  it('puts a shot last when the clip it followed is gone', () => {
    const edit = landShot({ clips: [clip('b')], making: [make('x', 'deleted')] }, 'x', clip('x'));
    expect(edit.clips.map((c) => c.id)).toEqual(['b', 'x']);
  });
  it('closes the gap when a failed shot is dismissed', () => {
    const edit = dismissShot({ clips: [clip('a'), clip('z')], making: [make('bad', 'a'), make('next', 'bad')] }, 'bad');
    expect(ids(shotStrip(edit))).toEqual(['a', 'next', 'z']);
  });
  it('lands a shot once', () => {
    const once = landShot({ clips: [], making: [make('a')] }, 'a', clip('a'));
    expect(landShot(once, 'a', clip('a'))).toBe(once);
  });
  it('does not add a shot again when it was already opened from the board', () => {
    const opened = { id: 'c1', path: 'create/a.mp4' };
    const edit = landShot({ clips: [opened], making: [make('a')] }, 'a', { id: 'a', path: 'create/a.mp4' });
    expect(edit).toEqual({ clips: [opened], making: [] });
  });
});

it('adds the camera move to the prompt, and nothing when there is none', () => {
  expect(cameraPrompt('A fox runs.', 'push-in')).toBe('A fox runs. Camera: slow push in.');
  expect(cameraPrompt('A fox runs', 'none')).toBe('A fox runs');
});

describe('a storyboard in the strip', () => {
  const film = { id: 'film', prompt: 'A coffee ad' };
  const shots = ['s1', 's2', 's3'].map((id) => ({ id, prompt: id }));
  const still = (id: string, more: object = {}) => ({ id, path: `${id}.png`, plan: { film: 'film' }, ...more });

  it('takes the place of the planning tile, in film order, whichever picture is drawn first', () => {
    let edit = expandFilm({ clips: [clip('a')], making: [{ ...film, after: 'a' }, make('later', 'film')] }, 'film', shots);
    expect(ids(shotStrip(edit))).toEqual(['a', 's1', 's2', 's3', 'later']);
    edit = landShot(edit, 's3', clip('s3'));
    edit = landShot(edit, 's1', clip('s1'));
    expect(ids(shotStrip(edit))).toEqual(['a', 's1', 's2', 's3', 'later']);
    expect(expandFilm(edit, 'film', shots)).toBe(edit);
  });
  it('puts a clip where its picture was, and keeps the picture and what was set on it', () => {
    const making = [{ id: 'job', prompt: 'x', after: 'a', replaces: 's1' }];
    const before = { clips: [clip('a'), still('s1', { title: 'Hello', transition: 'fade' }), still('s2')], making };
    expect(ids(shotStrip(before))).toEqual(['a', 's1', 's2']);
    expect(shotStrip(before)[1]).toMatchObject({ clip: { id: 's1' }, making: { id: 'job' } });
    const after = landShot(before, 'job', { id: 'job', path: 'job.mp4', transition: 'none' });
    expect(after.making).toEqual([]);
    expect(after.clips).toEqual([clip('a'), { id: 's1', path: 'job.mp4', plan: { film: 'film' }, title: 'Hello', transition: 'fade', still: 's1.png' }, still('s2')]);
    // Made again: the picture is still the drawn one, not the first clip.
    const again = landShot({ ...after, making: [{ id: 'job2', prompt: 'x', replaces: 's1' }] }, 'job2', { id: 'job2', path: 'job2.mp4' });
    expect(again.clips[1]).toMatchObject({ id: 's1', path: 'job2.mp4', still: 's1.png' });
  });
  it('keeps words and a length changed while the new picture was drawn', () => {
    const edit = { clips: [{ id: 's1', path: 's1.png', kind: 'image', end: 10, plan: { film: 'film', picture: 'Typed since', seconds: 10 } }, still('s2')], making: [{ id: 'new', prompt: 'x', replaces: 's1' }] };
    const after = landShot(edit, 'new', { id: 'new', path: 'new.png', kind: 'image', end: 5, plan: { film: 'film', picture: 'As asked', seconds: 5 } } as never);
    expect(after.clips[0]).toEqual({ id: 's1', path: 'new.png', kind: 'image', end: 10, plan: { film: 'film', picture: 'Typed since', seconds: 10 } });
  });
  it('still shows and lands a clip whose picture was removed while it was made', () => {
    const edit = { clips: [clip('a'), clip('b')], making: [{ id: 'job', prompt: 'x', after: 'a', replaces: 'gone' }] };
    expect(ids(shotStrip(edit))).toEqual(['a', 'job', 'b']);
    expect(landShot(edit, 'job', clip('job')).clips.map((c) => c.id)).toEqual(['a', 'job', 'b']);
  });
  it('does not keep a second copy of a clip that was opened from the board first', () => {
    const edit = { clips: [still('s1'), { id: 'opened', path: 'job.mp4' }], making: [{ id: 'job', prompt: 'x', replaces: 's1' }] };
    expect(landShot(edit, 'job', { id: 'job', path: 'job.mp4' }).clips.map((c) => c.id)).toEqual(['s1']);
  });
  it('matches a redrawn picture to another drawn shot of its film, never to itself', () => {
    const clips = [{ id: 'other', path: 'o.png', plan: { film: 'else' } }, still('s1', { path: 's1.mp4', still: 's1.png' }), still('s2')];
    expect(matchFor(clips, 'film', 's2')).toBe('s1.png');
    expect(matchFor(clips, 'film', 's1')).toBe('s2.png');
    expect(matchFor([still('s1')], 'film', 's1')).toBeUndefined();
  });
});
