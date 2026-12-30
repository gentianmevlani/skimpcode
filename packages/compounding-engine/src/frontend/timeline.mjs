// Probe an already isolated Playwright page. The host owns navigation and the scene contract.
export const timelineRules = [
  { when: 'story/crossing', op: 'stage.extend', css: '.track{height:240vh}' },
  {
    when: 'story/split',
    op: 'stage.stack',
    css: '@media(max-width:720px){.spread{grid-template-columns:1fr;gap:12px}.cover{height:27vh}}',
  },
  {
    when: 'board/spill',
    op: 'status.wrap',
    css: '.badge{white-space:normal;overflow-wrap:anywhere;min-width:0}',
  },
  {
    when: 'board/collision',
    op: 'status.stack',
    css: '@media(max-width:720px){.summary{grid-template-columns:1fr;gap:8px}}',
  },
  { when: 'board/drawer', op: 'drawer.dock', css: '.drawer{top:var(--bar)}' },
];
const settle = () =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
export async function timeline(
  page,
  kind,
  obligations,
  {
    widths = [
      [390, 844],
      [768, 1024],
      [1280, 800],
    ],
    snapshot,
  } = {},
) {
  if (!['story', 'board'].includes(kind) || !widths.length) throw Error('Missing timeline contract');
  const frames = [],
    queries = [];
  const story = kind === 'story';
  for (const [width, height] of widths)
    for (const motion of ['no-preference', 'reduce']) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: motion });
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const proof = obligations();
      for (const count of story ? [0] : [1, 50]) {
        if (!story) {
          if ((await page.locator('tbody tr').count()) !== count) await page.locator('#load').click();
          if ((await page.locator('tbody tr').count()) !== count) throw Error('Row transition failed');
        }
        for (const pct of [0, 25, 50, 75, 100]) {
          await page.evaluate(
            (p) => scrollTo(0, Math.round(((document.documentElement.scrollHeight - innerHeight) * p) / 100)),
            pct,
          );
          for (const state of story ? ['closed'] : ['closed', 'open', 'restored']) {
            if (state !== 'closed') await page.locator('#toggle').press('Enter');
            await page.evaluate(settle);
            const result = await page.evaluate(
              ({ story, state, pct, motion }) => {
                function get(selector) {
                  const el = document.querySelector(selector);
                  if (!el || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
                    throw Error('Missing ' + selector);
                  const { left: x, right: r, top: y, bottom: b, width, height } = el.getBoundingClientRect();
                  if (!width || !height) throw Error('Empty ' + selector);
                  return { x, r, y, b, overflow: el.scrollWidth - el.clientWidth };
                }
                const max = document.documentElement.scrollHeight - innerHeight;
                if (
                  Math.abs(scrollY - Math.round((max * pct) / 100)) > 1 ||
                  matchMedia('(prefers-reduced-motion: reduce)').matches !== (motion === 'reduce')
                )
                  throw Error('Timeline mismatch');
                const boxes = { bar: get('header') };
                if (story) {
                  if (max < innerHeight - 1) throw Error('Missing scroll span');
                  Object.assign(boxes, { copy: get('.copy'), art: get('.cover'), caption: get('.caption') });
                } else {
                  Object.assign(boxes, {
                    title: get('.title'),
                    badge: get('.badge'),
                    summary: get('.summary'),
                  });
                  const open = state === 'open',
                    toggle = document.querySelector('#toggle');
                  if (
                    document.querySelector('.drawer').checkVisibility() !== open ||
                    toggle.getAttribute('aria-expanded') !== String(open) ||
                    (state !== 'closed' && document.activeElement !== toggle)
                  )
                    throw Error('Drawer state or focus mismatch');
                  if (open) boxes.drawer = get('.drawer');
                  if (document.querySelectorAll('tbody tr').length === 50 && max <= 0)
                    throw Error('Rows did not expand');
                }
                return { boxes, scroll: scrollY, max, content: document.documentElement.scrollWidth };
              },
              { story, state, pct, motion },
            );
            const { boxes: b } = result,
              issues = [];
            const frame = { width, height, motion, count, pct, state, ...result, issues };
            const le = (tag, x, y) => {
              const a = Math.round(x * 1000),
                c = Math.round(y * 1000);
              if (a > c) issues.push(tag);
              proof.le(kind + '/' + tag, a, c);
            };
            const inside = (tag, box, parent = { x: 0, r: width, y: 0, b: height }) => {
              le(tag, parent.x, box.x);
              le(tag, box.r, parent.r);
              le(tag, parent.y, box.y);
              le(tag, box.b, parent.b);
            };
            const apart = (tag, a, c) => {
              const gap = Math.max(a.x - c.r, c.x - a.r, a.y - c.b, c.y - a.b);
              le(tag, 0, gap);
              return gap / width;
            };
            inside('pin', b.bar);
            le('pin', b.bar.y, 0);
            if (story) {
              frame.shape = {
                gap: apart('split', b.art, b.copy),
                height: (b.art.b - b.art.y) / (b.copy.b - b.copy.y),
                travel: result.max / height,
              };
              inside('split', b.art);
              inside('split', b.copy);
              inside('crossing', b.caption);
              apart('crossing', b.caption, b.bar);
              apart('crossing', b.caption, b.copy);
              apart('crossing', b.caption, b.art);
              apart('split', b.bar, b.copy);
              apart('split', b.bar, b.art);
            } else {
              frame.shape = {
                gap: apart('collision', b.title, b.badge),
                width: (b.badge.r - b.badge.x) / (b.summary.r - b.summary.x),
              };
              inside('spill', b.badge, b.summary);
              inside('collision', b.title, b.summary);
              le('spill', b.badge.overflow, 0);
              le('collision', b.title.overflow, 0);
              if (b.drawer) {
                inside('drawer', b.drawer);
                apart('drawer', b.drawer, b.bar);
              }
            }
            le('overflow', result.content, width);
            frames.push(frame);
            if (snapshot) await snapshot(frame, page);
          }
        }
      }
      const answer = await proof.solve();
      queries.push({ width, motion, ...answer });
    }
  const passed =
    frames.every((x) => !x.issues.length) &&
    queries.every((q) => q.z3 === 'unsat' && q.cvc5 === 'unsat' && q.verdict === 'VERIFIED');
  return { kind, frames, queries, passed };
}
export function temporalPlan(before, rules) {
  const triggers = new Set();
  for (const f of before.frames) {
    for (const error of f.issues) {
      if (
        error === 'crossing' &&
        (f.pct === 0 || f.pct === 100 || f.motion === 'reduce' || f.shape.travel >= 1.4)
      )
        continue;
      if (error === 'drawer' && f.state !== 'open') continue;
      if (error === 'split' && f.width > 720) continue;
      triggers.add(before.kind + '/' + error);
    }
  }
  return rules.filter((x) => triggers.has(x.when));
}
export async function verifyTimelineRepair(probe, rules) {
  const before = await probe([]);
  const steps = before.passed ? [] : temporalPlan(before, rules);
  if (!steps.length) return { before, steps, accepted: false };
  const after = await probe(steps);
  const scope = (t) =>
    JSON.stringify(
      t.frames.map(({ width, height, motion, count, pct, state }) => [
        width,
        height,
        motion,
        count,
        pct,
        state,
      ]),
    );
  const proofs = after.queries.every(
    (q) => q.verdict === 'VERIFIED' && q.z3 === 'unsat' && q.cvc5 === 'unsat',
  );
  const accepted =
    proofs &&
    after.frames.every((f) => !f.issues.length) &&
    before.frames.length > 0 &&
    before.kind === after.kind &&
    scope(before) === scope(after) &&
    after.passed &&
    after.queries.length === before.queries.length &&
    after.queries.length > 0;
  return { before, after, steps, accepted };
}
