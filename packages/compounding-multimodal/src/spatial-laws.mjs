import { executeDualSmtObligation } from '../../compounding-capital/src/semantic-contracts.mjs';

const corners = ['x0', 'y0', 'x1', 'y1'];

/**
 * Verify one observed layout in CSS millipixels and one explicitly supplied
 * foreground/background luminance pair. Box edges may touch. The solver's
 * claim is conditional on these measurements and their coordinate space.
 */
export async function verifyVisualLayout({
  viewport, target, sibling, foregroundLuminanceU1e6, backgroundLuminanceU1e6, minimumContrastMilli = 4500,
} = {}) {
  const declarations = [];
  for (const [name, box] of Object.entries({ viewport, target, sibling })) {
    for (const corner of corners) {
      const value = box?.[corner];
      if (!Number.isSafeInteger(value) || value < 0 || value > 100_000_000) {
        return { ok: false, code: 'INVALID_CSS_MILLIPIXELS' };
      }
      declarations.push(`(define-fun ${name}_${corner} () Int ${value})`);
    }
  }
  const luminances = [foregroundLuminanceU1e6, backgroundLuminanceU1e6];
  if (!luminances.every(lum => Number.isSafeInteger(lum) && lum >= 0 && lum <= 1_000_000) ||
      !Number.isSafeInteger(minimumContrastMilli) || minimumContrastMilli < 1000 || minimumContrastMilli > 21000) {
    return { ok: false, code: 'INVALID_CONTRAST_INPUT' };
  }
  const laws = [];
  for (const child of ['target', 'sibling']) {
    for (const axis of ['x', 'y']) {
      laws.push(`(<= viewport_${axis}0 ${child}_${axis}0)`, `(< ${child}_${axis}0 ${child}_${axis}1)`,
        `(<= ${child}_${axis}1 viewport_${axis}1)`);
    }
  }
  laws.push('(or (<= target_x1 sibling_x0) (<= sibling_x1 target_x0) (<= target_y1 sibling_y0) (<= sibling_y1 target_y0))');
  const lighter = Math.max(...luminances);
  const darker = Math.min(...luminances);
  laws.push(`(>= (* 1000 (+ ${lighter} 50000)) (* ${minimumContrastMilli} (+ ${darker} 50000)))`);
  return executeDualSmtObligation({ declarations, assertions: [`(not (and ${laws.join(' ')}))`] });
}
