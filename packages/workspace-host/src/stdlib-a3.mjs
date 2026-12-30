// Production port of frozen Amendment-Frontend-3. Only bundled, pinned memory may supply edits.
import {
  compile,
  applyAtomic,
  verified,
  signatures,
  retrieve,
} from '../../compounding-engine/src/frontend/api.mjs';
import { verifiedStdlib } from './stdlib.mjs';
const { rules, index } = verifiedStdlib().a3;
const height = (b) => b.b - b.y;
export function witness(f) {
  const { visual, headline, 'primary-cta': cta } = f.landmarks;
  const copy = f.contain.find(([k]) => k === 'hero>div')?.[2];
  const measure = f.overflow.find(([k]) => k === 'headline');
  if (!visual || !headline || !cta || !copy || !measure || height(copy) <= 0 || copy.r <= copy.x)
    throw Error('Missing geometry');
  const h = height(visual) / height(copy),
    w = (measure[1] * 1000) / (copy.r - copy.x),
    fold = cta.b / (1000 * f.height);
  const center =
    Math.abs(copy.y + copy.b - (visual.y + visual.b)) / (2 * Math.max(height(copy), height(visual))) <=
    rules.centerTolerance;
  // A negative maximum separating-axis gap means overlap on BOTH axes.
  const gap =
    Math.min(...f.siblings.map(([, a, b]) => Math.max(b.x - a.r, a.x - b.r, b.y - a.b, a.y - b.b))) /
    (1000 * Math.min(f.width, f.height));
  return {
    width: f.width,
    h,
    w,
    fold,
    center,
    gap,
    margin: gap < 0 ? 'collision' : gap < rules.crowd ? 'crowded' : 'clear',
  };
}
export function geometry(facts) {
  const samples = facts.views.map((v) => witness(v.states[0].facts));
  const desktop = samples.filter((x) => x.width >= 1024);
  const tall = desktop.some((x) => x.center && x.h > rules.height);
  const spill = desktop.some((x) => x.fold > 1);
  const overflow = samples.some((x) => x.w > 1);
  const imbalance = desktop.some((x) => x.center && x.h > rules.height && x.fold > 1);
  const cell = tall ? 'tall' : 'short';
  return { samples, cell, spill, overflow, imbalance };
}
export function choose(facts, used, index) {
  const g = geometry(facts),
    errors = signatures(facts);
  const hits = retrieve(index, errors, used, true);
  // Skip inactive steps. Recompute witnesses after each staged edit.
  for (const op of rules[g.cell]) {
    if (used.includes(op)) continue;
    if (op === 'hero.balance') {
      if (g.imbalance && errors.includes('desktop/action.fold'))
        return { op, trigger: 'desktop/action.fold' };
      continue;
    }
    const hit = hits.find((x) => x.op === op);
    if (!hit) continue;
    if (op === 'headline.wrap' && !g.overflow) continue;
    if (op === 'headline.compact' && (!g.spill || (g.imbalance && !used.includes('headline.wrap')))) continue;
    return { op, trigger: hit.trigger };
  }
  // Responsive flow, alignment and contrast remain independent atomic rules.
  return hits.find((x) => ['hero.stack-tablet', 'hero.center', 'action.ink'].includes(x.op));
}
export async function previewA3({ brief, program, check, limit = 4 }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 4) throw Error('Invalid budget');
  const html = compile(brief, program),
    before = await check(html);
  const scope = (f) => JSON.stringify(f.views.map((v) => [v.width, ...v.states.map((s) => s.state)]));
  const history = [],
    original = { accepted: false, program, html, facts: before, history };
  let staged = program,
    facts = before;
  for (let n = 0; n < limit && !verified(facts); n++) {
    const hit = choose(facts, staged.edits, index);
    if (!hit) return original;
    const { op, trigger } = hit;
    staged = applyAtomic(brief, staged, op);
    const next = compile(brief, staged);
    facts = await check(next);
    history.push({ op, trigger });
    if (scope(facts) !== scope(before)) return original;
    if (verified(facts)) return { accepted: true, program: staged, html: next, facts, history };
  }
  return original;
}
