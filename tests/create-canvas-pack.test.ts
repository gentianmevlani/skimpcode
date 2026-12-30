import { describe, expect, it } from 'vitest';
import { CARD_W, pack } from '../src/workspace-product/v4/create-canvas';
import { IDEAS, inferKind, isDropPrompt } from '../src/workspace-product/v4/create';
import { LOOKS, TRANSITIONS, clipLen, type Clip } from '../shared/film-edit';
import { clipCssFilter } from '../src/workspace-product/v4/film-player';
import { NEUTRAL_ADJUST, PHOTO_PRESETS } from '../src/workspace-product/v4/photo-editor';

describe('create canvas masonry', () => {
  it('fills the shortest of four columns, in order, from the origin', () => {
    const h: Record<string, number> = { a: 100, b: 300, c: 100, d: 100, e: 50 };
    const slots = pack(Object.keys(h), (id) => h[id]!, { x: 10, y: 20 });
    expect(slots.a).toEqual({ x: 10, y: 20 });
    expect(slots.d).toEqual({ x: 10 + 3 * (CARD_W + 16), y: 20 });
    // a, c and d end at 136; b at 336: e goes under a (first shortest column).
    expect(slots.e).toEqual({ x: 10, y: 20 + 100 + 16 });
  });
  it('lets a wide card span columns without overlapping', () => {
    const h: Record<string, number> = { a: 100, site: 400, b: 100 };
    const w = (id: string) => (id === 'site' ? CARD_W * 2 + 16 : CARD_W);
    const slots = pack(Object.keys(h), (id) => h[id]!, { x: 0, y: 0 }, w);
    // a takes column 0; the site spans the first free pair (1-2); b fills column 3.
    expect(slots.site).toEqual({ x: CARD_W + 16, y: 0 });
    expect(slots.b).toEqual({ x: 3 * (CARD_W + 16), y: 0 });
  });
});

describe('crew kinds', () => {
  it('routes websites and decks to the agent crew, not a Studio Drop', () => {
    expect(inferKind('Landing page for a product launch of NOIR espresso')).toBe('site');
    expect(inferKind('10 slide pitch deck for NOIR')).toBe('slides');
  });
});

describe('create starter ideas', () => {
  it('keeps 6 concise labels that cover each major kind', () => {
    expect(IDEAS).toHaveLength(6);
    for (const idea of IDEAS) expect(idea.label.length).toBeLessThanOrEqual(22);
    expect(IDEAS.map((i) => inferKind(i.prompt))).toEqual(['image', 'logo', 'video', 'song', 'voice', 'document']);
  });
});

describe('video and photo editor helpers', () => {
  it('scales clip duration by speed and composes filters cleanly', () => {
    const c: Clip = { id: '1', path: 'a.mp4', kind: 'video', start: 2, end: 10, speed: 2, filter: 'cinematic', adjust: { brightness: 110, contrast: 100, saturate: 100, warmth: 15 } };
    expect(clipLen(c)).toBe(4);
    const css = clipCssFilter(c);
    expect(css).toContain('contrast(112%)');
    expect(css).toContain('brightness(110%)');
    expect(css).toContain('sepia(15%)');
    expect(TRANSITIONS.length).toBeGreaterThanOrEqual(6);
    expect(LOOKS.length).toBeGreaterThanOrEqual(8);
  });

  it('defines neutral photo defaults and curated looks', () => {
    expect(NEUTRAL_ADJUST.exposure).toBe(0);
    expect(NEUTRAL_ADJUST.highlights).toBe(0);
    expect(NEUTRAL_ADJUST.shadows).toBe(0);
    expect(PHOTO_PRESETS.length).toBeGreaterThanOrEqual(8);
  });
});

describe('studio drop detection', () => {
  it('turns launch-sized asks into a drop and leaves single asks alone', () => {
    expect(isDropPrompt('Launch a minimalist espresso brand called NOIR')).toBe(true);
    expect(isDropPrompt('Brand identity for a bike shop')).toBe(true);
    expect(isDropPrompt('Minimalist vector logo for a bike repair shop called Spoke & Chain')).toBe(false);
    expect(isDropPrompt('Product photo of a matte black water bottle')).toBe(false);
  });
});
