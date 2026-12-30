import { expect, it } from 'vitest';
import { computeStudioWindowBounds, restoreStudioBounds } from '../islx/desktop/window-geometry';

const laptop = { x: 0, y: 25, width: 1440, height: 812 };
const second = { x: 1440, y: 0, width: 2560, height: 1415 };

it('opens the first window inside the screen it is on', () => {
  for (const area of [laptop, second, { x: 0, y: 25, width: 1280, height: 712 }, { x: -1024, y: 0, width: 1024, height: 640 }]) {
    const b = computeStudioWindowBounds(area);
    expect(b.x).toBeGreaterThanOrEqual(area.x);
    expect(b.y).toBeGreaterThanOrEqual(area.y);
    expect(b.x + b.width).toBeLessThanOrEqual(area.x + area.width);
    expect(b.y + b.height).toBeLessThanOrEqual(area.y + area.height);
  }
  expect(computeStudioWindowBounds(second)).toMatchObject({ width: 1440, height: 920 });
});

it('puts the window back where it was left', () => {
  const left = { x: 1600, y: 90, width: 1180, height: 720 };
  expect(restoreStudioBounds(left, [laptop, second])).toEqual(left);
  // Partly over an edge, the way people park windows, is still where they left it.
  expect(restoreStudioBounds({ x: -300, y: 60, width: 1200, height: 700 }, [laptop])).toEqual({ x: -300, y: 60, width: 1200, height: 700 });
});

it('brings it back when its screen is gone or its title bar is out of reach', () => {
  const inside = (b: { x: number; y: number; width: number; height: number } | null) => !!b && b.x >= 0 && b.y >= 25 && b.x + b.width <= 1440 && b.y + b.height <= 837;
  expect(inside(restoreStudioBounds({ x: 1600, y: 90, width: 1180, height: 720 }, [laptop]))).toBe(true);
  expect(inside(restoreStudioBounds({ x: 1600, y: 90, width: 2400, height: 1300 }, [laptop]))).toBe(true);
  expect(inside(restoreStudioBounds({ x: 100, y: -400, width: 1180, height: 720 }, [laptop]))).toBe(true);
  expect(inside(restoreStudioBounds({ x: 100, y: 830, width: 1180, height: 720 }, [laptop]))).toBe(true);
});

it('ignores a saved place it cannot read', () => {
  for (const bad of [null, undefined, 'x', {}, { x: 1, y: 2, width: Number.NaN, height: 4 }, { x: '1', y: 2, width: 3, height: 4 }]) expect(restoreStudioBounds(bad, [laptop])).toBeNull();
  expect(restoreStudioBounds({ x: 1, y: 30, width: 1000, height: 700 }, [])).toBeNull();
});
