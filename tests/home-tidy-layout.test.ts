import { expect, test } from 'vitest';
import { DEFAULT_LAYOUT, fromCoarse, moveWidget, nudgeWidget, tidyLayout, type HomeWidget } from '../src/workspace-product/v4/home/home-layout';
import { overlaps } from '../src/workspace-product/v4/home/free-layout';

const w = (kind: string, col: number, row: number, width: number, h: number) =>
  ({ id: kind, kind, label: kind, col, row, w: width, h }) as HomeWidget;
const by = (l: readonly HomeWidget[]) => Object.fromEntries(l.map((x) => [x.kind, x]));
const clear = (l: readonly HomeWidget[]) => l.every((a, i) => l.every((b, j) => i === j || !overlaps(a, b)));

test('rises into empty rows, closes a sliver and keeps a chosen width', () => {
  const out = by(tidyLayout([w('a', 0, 0, 46, 8), w('b', 0, 20, 20, 8), w('c', 30, 20, 18, 8)]));
  expect(out.a).toMatchObject({ col: 0, row: 0, w: 48 });
  expect(out.b).toMatchObject({ col: 0, row: 8, w: 20 });
  expect(out.c).toMatchObject({ col: 30, row: 8, w: 18 });
});

test('dragging past the middle of a neighbour trades places, and back restores it', () => {
  const start = [w('a', 0, 0, 16, 16), w('b', 16, 0, 32, 16)];
  expect(by(moveWidget(start, 'a', 5, 0)).a).toMatchObject({ col: 0, row: 0 });
  const out = by(moveWidget(start, 'a', 20, 0));
  expect(out.b).toMatchObject({ col: 0, row: 0 });
  expect(out.a).toMatchObject({ col: 32, row: 0 });
  expect(moveWidget(start, 'a', 0, 0)).toEqual(start);
});

test('dragging down slots in between and never refuses or overlaps', () => {
  const start = [w('a', 0, 0, 24, 16), w('b', 24, 0, 24, 16), w('c', 0, 16, 48, 16)];
  const out = by(moveWidget(start, 'a', 0, 12));
  expect(out.c).toMatchObject({ row: 16 });
  expect(out.a).toMatchObject({ row: 32 });
  for (let col = 0; col < 48; col += 3) for (let row = 0; row < 100; row += 5)
    for (const { id } of DEFAULT_LAYOUT) expect(clear(moveWidget(DEFAULT_LAYOUT, id, col, row))).toBe(true);
  expect(by(nudgeWidget(start, 'a', 1, 0)).a!.col).toBe(24);
});

test('a 12-column layout keeps its look, and the untouched old default becomes the new one', () => {
  const store = { getItem: () => '1', setItem: () => undefined };
  expect(fromCoarse([{ kind: 'notes', col: 6, row: 0, w: 6, h: 5 }], store)![0]).toMatchObject({ col: 24, row: 0, w: 24, h: 20 });
  const old = 'accounts:0,0,8,4 spotify:8,0,4,4 insights:0,4,12,3 open-models:0,7,6,5 frontier-models:6,7,6,5 threads:0,12,6,5 health:6,12,6,5 feed-posthog:0,17,6,8 approvals:6,17,6,8 decisions:0,25,12,8 repo:0,33,6,5 efficiency:6,33,6,5 usage:0,38,6,4 projects:6,38,6,4 feed-github:0,42,6,8 feed-sentry:6,42,6,8'
    .split(' ').map((e) => { const [kind, box] = e.split(':'); const [col, row, w, h] = box!.split(',').map(Number); return { kind, col, row, w, h }; });
  expect(fromCoarse(old, store)).toEqual(DEFAULT_LAYOUT);
  expect(tidyLayout(DEFAULT_LAYOUT)).toEqual(DEFAULT_LAYOUT);
});
