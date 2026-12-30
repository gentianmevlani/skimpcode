import { describe, expect, it } from 'vitest';
import {
  addCut, addShot, captionAt, captionsFromWords, initialEdit, isKept, keptSpans, nextKept, outputDuration, removeCut, setCaptionText,
  setCut, setShot, setTrim, toOutput, type DemoEdit,
} from '../src/workspace-product/v4/demo/edit';
import { cameraTrack, layoutFor, outputSize, type TakeEvent } from '../src/workspace-product/v4/demo/production';

const click = (t: number, x = 0.3, y = 0.4): TakeEvent => ({ kind: 'click', t, x, y, button: 'left' });
const base = (duration = 20): DemoEdit => ({ trimStart: 0, trimEnd: duration, cuts: [], shots: [], captions: [] });

describe('demo edit', () => {
  it('starts with the whole take and the shots found from its clicks', () => {
    const e = initialEdit([click(2), click(3), click(12)], 20);
    expect(e.trimStart).toBe(0); expect(e.trimEnd).toBe(20);
    expect(e.shots).toHaveLength(2);
    expect(e.shots[0]!.start).toBeCloseTo(1.55);
  });

  it('plays the kept parts back to back and maps source time to output time', () => {
    let e = setTrim(base(), 1, 18, 20);
    e = addCut(e, 5, 3); // 5..8 removed
    expect(keptSpans(e)).toEqual([{ start: 1, end: 5 }, { start: 8, end: 18 }]);
    expect(outputDuration(e)).toBeCloseTo(14);
    expect(toOutput(e, 9)).toBeCloseTo(5);
    expect(isKept(e, 6)).toBe(false);
    expect(nextKept(e, 6)).toBe(8);
    expect(nextKept(e, 0)).toBe(1);
    expect(nextKept(e, 18)).toBeNull();
  });

  it('merges cuts that touch and keeps them inside the trim', () => {
    let e = addCut(base(), 4, 2);
    e = addCut(e, 5, 2);
    expect(e.cuts).toEqual([{ start: 4, end: 7 }]);
    e = setTrim(e, 5, 15, 20);
    expect(e.cuts).toEqual([{ start: 5, end: 7 }]);
    expect(removeCut(e, 0).cuts).toEqual([]);
    const short = setTrim(base(), 0, 1, 20);
    expect(addCut(short, 0, 2)).toBe(short);
  });

  it('never lets a dragged cut run over its neighbour or out of the trim', () => {
    let e = addCut(addCut(base(), 2, 2), 10, 2);
    e = setCut(e, 0, 7, 11);
    expect(e.cuts[0]).toEqual({ start: 7, end: 10 });
    e = setCut(e, 1, 17, 30);
    expect(e.cuts[1]).toEqual({ start: 17, end: 20 });
  });

  it('adds a shot at the playhead, refuses one inside another, and clamps edits', () => {
    let e = addShot(base(), 5, { x: 0.2, y: 0.8 }, 20);
    expect(e.shots).toEqual([{ start: 5, end: 7.5, x: 0.2, y: 0.8 }]);
    expect(addShot(e, 6, null, 20)).toBe(e);
    e = addShot(e, 8, null, 20);
    e = setShot(e, 0, { start: 5, end: 12, scale: 9 });
    expect(e.shots[0]!.end).toBe(8);
    expect(e.shots[0]!.scale).toBe(4);
  });

  it('uses a shot’s own zoom in the camera track', () => {
    const shots = [{ start: 0, end: 5, x: 0.5, y: 0.5, scale: 2.5 }];
    const track = cameraTrack([], shots, 5, 1.5);
    expect(track[track.length - 1]!.scale).toBeGreaterThan(2.4);
  });

  it('turns timed words into caption lines and lets the owner fix them', () => {
    const words = [
      { text: 'Open', start: 0.5, end: 0.8 }, { text: 'the', start: 0.8, end: 0.9 }, { text: 'settings.', start: 0.9, end: 1.4 },
      { text: 'Then', start: 3, end: 3.2 }, { text: 'click', start: 3.2, end: 3.5 }, { text: 'save', start: 3.5, end: 3.9 },
    ];
    const caps = captionsFromWords(words);
    expect(caps.map(c => c.text)).toEqual(['Open the settings.', 'Then click save']);
    expect(caps[0]!.end).toBeCloseTo(2.6);
    expect(captionAt(caps, 3.4)?.text).toBe('Then click save');
    const e = setCaptionText({ ...base(), captions: caps }, 1, '  Then press   Save ');
    expect(e.captions[1]!.text).toBe('Then press Save');
    expect(setCaptionText(e, 0, ' ').captions).toHaveLength(1);
  });
});

describe('demo layout', () => {
  it('keeps the take’s own shape by default and fixed sizes for the presets', () => {
    expect(outputSize(2880, 1800)).toEqual({ width: 1920, height: 1200 });
    expect(outputSize(2880, 1800, 'tall')).toEqual({ width: 1080, height: 1920 });
  });

  it('fits the screen inside a vertical video without stretching it', () => {
    const l = layoutFor(1920, 1080, true, { aspect: 'tall', padding: 0.05 });
    expect(l.width).toBe(1080); expect(l.height).toBe(1920);
    expect(l.screen.width / l.screen.height).toBeCloseTo(16 / 9, 2);
    expect(l.screen.x).toBe(54);
    expect(Math.abs(l.screen.y + l.screen.height / 2 - 960)).toBeLessThanOrEqual(1);
  });

  it('without a frame fills the output edge to edge in the take’s own shape', () => {
    const l = layoutFor(1600, 1000, false);
    expect(l.screen).toEqual({ x: 0, y: 0, width: 1600, height: 1000 });
    expect(l.radius).toBe(0);
  });
});
