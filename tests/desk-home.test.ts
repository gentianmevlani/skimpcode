import { expect, it } from 'vitest';
import { iconRects, parseIconSpots, placeDesktopCanvas, placePane, type DeskRect } from '../shared/desk-layer';

const area = { x: 0, y: 30, width: 3440, height: 1340 };
const pane = { width: 380, height: 620 };
const touches = (a: DeskRect, b: DeskRect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const clear = (at: DeskRect, icons: DeskRect[]) => !icons.some((icon) => touches(at, icon));

it('reads Finder’s list, and treats -1, -1 as an icon Finder arranges itself', () => {
  expect(parseIconSpots('3242, 113, -1, -1, 80, 700\n')).toEqual([{ x: 3242, y: 113 }, null, { x: 80, y: 700 }]);
  for (const bad of ['', 'missing value', '1, 2, 3', 'execution error: -1743']) expect(parseIconSpots(bad)).toEqual([]);
});

it('takes the top left while Finder keeps its icons sorted down the right', () => {
  const icons = iconRects(Array(23).fill(null), 96, area);
  expect(icons[0]).toMatchObject({ x: 3440 - 160, y: 30 });
  expect(icons[8]!.x).toBe(3440 - 320);
  const at = placePane(area, pane, icons);
  expect(at).toEqual({ x: 24, y: 54, ...pane });
  expect(clear(at, icons)).toBe(true);
});

it('moves past folders someone keeps at the top left', () => {
  const icons = iconRects([{ x: 90, y: 120 }, { x: 90, y: 300 }, { x: 250, y: 120 }], 96, area);
  const at = placePane(area, pane, icons);
  expect(clear(at, icons)).toBe(true);
  expect(at.x + at.y).toBeLessThan(500);
});

it('stays on the screen and covers the fewest icons when nothing is free', () => {
  const small = { x: 0, y: 25, width: 1280, height: 700 };
  const icons = iconRects(Array(60).fill(null), 64, small);
  const at = placePane(small, pane, icons);
  expect(at.x).toBeGreaterThanOrEqual(0);
  expect(at.x + at.width).toBeLessThanOrEqual(1280);
  expect(at.y + at.height).toBeLessThanOrEqual(725);
  // A pane taller than the screen still starts at its top left.
  expect(placePane(small, { width: 380, height: 900 }, icons).y).toBe(49);
});

it('works on a second display to the left of the main one', () => {
  expect(placePane({ x: -1440, y: 25, width: 1440, height: 850 }, pane, [])).toMatchObject({ x: -1416, y: 49 });
});

it('reserves at least a 220px right folder strip on an empty desktop', () => {
  const canvas = placeDesktopCanvas(area, []);
  expect(canvas).toEqual({ x: 0, y: 30, width: 3440 - 220, height: 1340 });
  expect(area.x + area.width - (canvas.x + canvas.width)).toBeGreaterThanOrEqual(220);
});

it('widens the right gutter cleanly to clear 1 or 2 right-edge Finder icon columns', () => {
  const oneCol = iconRects(Array(6).fill(null), 64, area);
  const canvas1 = placeDesktopCanvas(area, oneCol);
  expect(clear(canvas1, oneCol)).toBe(true);
  expect(area.x + area.width - (canvas1.x + canvas1.width)).toBe(220);

  const twoCols = iconRects(Array(18).fill(null), 96, area);
  const minRightLeft = Math.min(...twoCols.map((icon) => icon.x));
  const canvas2 = placeDesktopCanvas(area, twoCols);
  expect(clear(canvas2, twoCols)).toBe(true);
  expect(canvas2.x + canvas2.width).toBeLessThanOrEqual(minRightLeft - 16);
  expect(canvas2).toMatchObject({ x: 0, y: 30, height: 1340 });
});

it('ignores stray icons placed on the left half of the desktop', () => {
  const leftStrays = iconRects([{ x: 90, y: 120 }, { x: 250, y: 400 }, { x: 800, y: 200 }], 96, area);
  const canvas = placeDesktopCanvas(area, leftStrays);
  expect(canvas).toEqual({ x: 0, y: 30, width: 3440 - 220, height: 1340 });
});

it('clamps the right gutter so the widget canvas never collapses on cluttered or narrow screens', () => {
  const cluttered = iconRects(Array(80).fill(null), 96, area);
  const wideCanvas = placeDesktopCanvas(area, cluttered);
  const wideGutter = area.x + area.width - (wideCanvas.x + wideCanvas.width);
  expect(wideGutter).toBeLessThanOrEqual(Math.round(area.width * 0.34));
  expect(wideCanvas.width).toBeGreaterThanOrEqual(640);

  const laptop = { x: 0, y: 25, width: 1280, height: 700 };
  const laptopCluttered = iconRects(Array(60).fill(null), 96, laptop);
  const laptopCanvas = placeDesktopCanvas(laptop, laptopCluttered);
  const laptopGutter = laptop.x + laptop.width - (laptopCanvas.x + laptopCanvas.width);
  expect(laptopGutter).toBeLessThanOrEqual(Math.round(laptop.width * 0.34));
  expect(laptopCanvas.width).toBeGreaterThanOrEqual(640);

  const narrow = { x: 0, y: 25, width: 520, height: 500 };
  const narrowCanvas = placeDesktopCanvas(narrow, []);
  expect(narrowCanvas.width).toBeGreaterThanOrEqual(360);
  expect(narrowCanvas.height).toBeGreaterThanOrEqual(360);
});

it('handles negative-origin displays and custom options for placeDesktopCanvas', () => {
  const leftDisplay = { x: -1440, y: 25, width: 1440, height: 850 };
  const icons = iconRects(Array(12).fill(null), 96, leftDisplay);
  const canvas = placeDesktopCanvas(leftDisplay, icons, { inset: 8 });
  expect(canvas.x).toBe(-1432);
  expect(canvas.y).toBe(33);
  expect(canvas.height).toBe(834);
  expect(clear(canvas, icons)).toBe(true);
});
