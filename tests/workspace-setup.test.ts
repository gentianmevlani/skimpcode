import { writePrefs } from '../src/workspace-product/v4/desktop';
import { cityOffset, loadCities, saveCities } from '../src/workspace-product/v4/home/world-clock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeWidgets, morfLayoutKey, readMorfLayout, rememberSetup, setupState, startPage } from '../src/workspace-product/v4/setup-state';
import { DEFAULT_LAYOUT } from '../src/workspace-product/v4/home/home-layout';

afterEach(() => vi.unstubAllGlobals());

describe('SkimpCode setup', () => {
  it('persists skip and only accepts known starting surfaces', () => {
    const store = new Map();
    vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: store.set.bind(store) });
    expect(setupState()).toBeNull();
    rememberSetup('skipped');
    expect(setupState()).toBe('skipped');
    expect(startPage()).toBe('home');
    // Modes always opens on Home or Command; the goal still picks the page in Classic.
    rememberSetup('code');
    expect(startPage()).toBe('home');
    writePrefs({ layout: 'classic' });
    expect(startPage()).toBe('workspaces');
    rememberSetup('design');
    expect(startPage()).toBe('create');
    store.set('skimpcode.setup.v1', 'constructor');
    expect(setupState()).toBeNull();
  });
  it('merges compatible Morf widget types once and discards payloads', () => {
    const data = JSON.stringify({ [morfLayoutKey]: [
      {kind:'notes', body:'private', row:999999}, {kind:'notes'}, {kind:'calendar-week'},
      {kind:'project-memory'}, {kind:'constructor'}, {kind:'apps'}, null,
    ] });
    const result = readMorfLayout(data);
    expect(result).toMatchObject({kinds:['notes','calendar','threads'], skipped:4});
    const merged = mergeWidgets([...DEFAULT_LAYOUT], result.kinds);
    expect(merged.slice(0, DEFAULT_LAYOUT.length)).toEqual(DEFAULT_LAYOUT);
    expect(merged.slice(DEFAULT_LAYOUT.length).map(w => w.kind)).toEqual(['threads']);
    expect(JSON.stringify(merged)).not.toMatch(/private|999999/);
    expect(mergeWidgets(merged, result.kinds)).toEqual(merged);
  });
  it('rejects malformed and oversized layouts', () => {
    for (const data of ['{', '{}', '[]', 'x'.repeat(262145), JSON.stringify(Array(257).fill({kind:'notes'}))])
      expect(() => readMorfLayout(data)).toThrow();
  });
});

describe('Morf desktop migration', () => {
  it('flattens displays, normalizes feed instances and keeps only supported cities', () => {
    const board = { version: 1, pages: [{ placements: {
      '1200x800': [{widgetId:'home:world-clock',x:300,y:100,w:400,h:200}, {widgetId:'web:private-url'}],
      '1200x800@-1200,0': [{widgetId:'home:feed-posthog#2'}, {widgetId:'home:feed-posthog'}],
    }}] };
    const result = readMorfLayout(JSON.stringify({
      'morf.workspace.layout.v1@business:test': board,
      'morf.desk.world-clock.v1': {zones:['Asia/Tokyo','invalid','Asia/Tokyo','Asia/Kolkata']},
    }));
    expect(result.kinds).toEqual(['world-clock','feed-posthog']);
    expect(result.skipped).toBe(2);
    expect(result.zones).toEqual(['Asia/Tokyo','Asia/Kolkata']);
    expect(result.boxes.get('world-clock')).toEqual({col:12,row:8,w:16,h:16});
    expect(JSON.stringify(result)).not.toContain('private-url');
    expect(() => readMorfLayout(JSON.stringify({'morf.board.v2':board,'morf.workspace.layout.v1':board}))).toThrow(/one Morf board/);
  });
  it('reserves valid placements, moves conflicts, rejects massive rectangles and imports once', () => {
    const result = readMorfLayout(JSON.stringify([
      {kind:'date',col:0,row:0,w:4,h:4}, {kind:'notes',col:0,row:0,w:4,h:4},
      {kind:'calendar',col:4,row:0,w:4,h:4}, {kind:'calculator',col:0,row:0,w:4,h:1e12},
    ]));
    expect(result.boxes.size).toBe(3);
    const layout = mergeWidgets([],result.kinds,result.boxes);
    expect(layout.find(w => w.kind === 'notes')).toMatchObject({col:32,row:0,w:16,h:16});
    expect(mergeWidgets(layout,result.kinds,result.boxes)).toEqual(layout);
  });
  it('preserves saved cities and computes daylight saving, date rollover and half hours', () => {
    const store = new Map();
    vi.stubGlobal('localStorage', {getItem:(k:string) => store.get(k) ?? null,setItem:store.set.bind(store)});
    saveCities(['Asia/Tokyo']);
    saveCities(['Europe/London'],true);
    expect(loadCities()).toEqual(['Asia/Tokyo']);
    expect(cityOffset(new Date('2026-07-01T23:30Z'),'Asia/Kolkata','America/New_York')).toEqual({minutes:570,day:1});
    expect(cityOffset(new Date('2026-01-01T23:30Z'),'Asia/Kolkata','America/New_York')).toEqual({minutes:630,day:1});
  });
});
