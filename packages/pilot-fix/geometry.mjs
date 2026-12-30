import { createHash } from 'node:crypto';
import { runDualSmtSolver } from '../prover-smt/solvers.mjs';

// Keep the eight Amendment 4 viewports. Coordinates in the solver are integer millipixels.
export const viewports = [[375, 812], [360, 800], [768, 1024], [900, 960],
  [1024, 768], [1280, 800], [1366, 768], [1440, 900]];
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Runs in a separate, offline Chrome context. Page copy and selectors never enter the model request.
function measure() {
  if (document.querySelector('script:not([type="application/ld+json"]),iframe,frame,object,embed,base,meta[http-equiv="refresh" i]')) {
    throw Error('Open a static HTML export without scripts, frames or redirects.');
  }
  if ([...document.images].some(i => !i.complete || !i.naturalWidth)) throw Error('An image did not load in the offline preview.');
  const path = el => {
    const parts = [];
    while (el && el !== document.body) {
      if (/^[a-zA-Z][\w-]*$/.test(el.id) && document.querySelectorAll('#' + el.id).length === 1) {
        parts.unshift('#' + el.id);
        return parts.join(' > ');
      }
      parts.unshift(':nth-child(' + (1 + Array.prototype.indexOf.call(el.parentElement.children, el)) + ')');
      el = el.parentElement;
    }
    return ['body', ...parts].join(' > ');
  };
  const nodes = [...document.body.querySelectorAll(
    'a[href],button,input,select,textarea,summary,label,[role="button"],[role="link"],h1,h2,h3,h4,h5,h6,p,[data-landmark]'
  )].filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getClientRects().length);
  if (!nodes.length || nodes.length > 160) throw Error('Choose a section with 1–160 visible controls or landmarks.');
  const m = n => Math.round(n * 1000);
  const boxes = nodes.map((el, i) => {
    const r = el.getBoundingClientRect();
    const group = el.parentElement;
    const interactive = el.matches('a,button,input,select,textarea,summary,[role="button"],[role="link"]');
    const clip = [];
    for (let p = group; p && p !== document.body; p = p.parentElement) {
      const style = getComputedStyle(p);
      const b = p.getBoundingClientRect();
      if (/hidden|clip/.test(style.overflowX)) clip.push(['x', m(b.left), m(b.right)]);
      if (/hidden|clip/.test(style.overflowY)) clip.push(['y', m(b.top), m(b.bottom)]);
    }
    return {
      id: path(el), group: path(group), tag: el.localName, display: getComputedStyle(group).display,
      nav: !!group.closest('nav,[role="navigation"]'), interactive, clip,
      x: m(r.left), y: m(r.top), r: m(r.right), b: m(r.bottom),
      inner: interactive && el.clientWidth && !el.matches('input,textarea,select')
        ? [el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight] : null,
      peers: nodes.flatMap((other, j) => j < i && !el.contains(other) && !other.contains(el) ? [j] : []),
    };
  });
  return { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, boxes };
}

function literal(n) {
  if (!Number.isSafeInteger(n)) throw Error('Invalid Chrome measurement.');
  return n < 0 ? `(- ${-n})` : String(n);
}

// As in the original geometry verifier, refute the negation of the conjunction.
// Independently evaluate each predicate to locate the counterexample for the pointer.
export async function prove(facts, solve = runDualSmtSolver) {
  const laws = [], issues = [];
  function any(kind, indices, pairs) {
    const tests = pairs.map(([a, b]) => `(<= ${literal(a)} ${literal(b)})`);
    laws.push(tests.length === 1 ? tests[0] : `(or ${tests.join(' ')})`);
    if (!pairs.some(([a, b]) => a <= b)) issues.push({ kind, indices });
  }
  const { width, boxes } = facts;
  if (!boxes.length) throw Error('No geometry to verify.');
  for (const [i, a] of boxes.entries()) {
    any('left overflow', [i], [[0, a.x]]);
    any('right overflow', [i], [[a.r, width * 1000]]);
    any('above page', [i], [[0, a.y]]);
    any('zero width', [i], [[a.x + 1, a.r]]);
    any('zero height', [i], [[a.y + 1, a.b]]);
    for (const [axis, lo, hi] of a.clip) {
      any('clipped', [i], [[lo, a[axis]]]);
      any('clipped', [i], [[axis === 'x' ? a.r : a.b, hi]]);
    }
    if (a.inner) {
      any('label overflow', [i], [[a.inner[0], a.inner[1] + 1]]);
      any('label overflow', [i], [[a.inner[2], a.inner[3] + 1]]);
    }
    for (const j of a.peers) {
      const b = boxes[j];
      any('collision', [i, j], [[a.r, b.x], [b.r, a.x], [a.b, b.y], [b.b, a.y]]);
    }
  }
  any('page overflow', [], [[facts.scrollWidth, width]]);
  const query = `(set-logic QF_LIA)\n(assert (not (and ${laws.join(' ')})))\n(check-sat)\n`;
  const proof = await solve(query, { timeoutMs: 2500 });
  if (proof.z3.status === 'unavailable' && proof.cvc5.status === 'unavailable') {
    throw Error('Install Z3 and cvc5 to verify layout proofs (for example: brew install z3 cvc5).');
  }
  if (proof.z3.status === 'unavailable') {
    throw Error('Install Z3 to verify layout proofs (for example: brew install z3).');
  }
  if (proof.cvc5.status === 'unavailable') {
    throw Error('Install cvc5 to verify layout proofs (for example: brew install cvc5).');
  }
  const expected = issues.length ? 'sat' : 'unsat';
  if (proof.z3.status !== expected || proof.cvc5.status !== expected) {
    throw Error(`Geometry unresolved at ${width}px. Z3 ${proof.z3.status}, cvc5 ${proof.cvc5.status}.`);
  }
  return { issues, z3: proof.z3.status, cvc5: proof.cvc5.status, checks: laws.length, queryHash: digest(query) };
}

const origin = 'https://preview.invalid/';
const policy = "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export async function render(browser, html, readAsset, signal) {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', acceptDownloads: false,
    reducedMotion: 'reduce', deviceScaleFactor: 2, javaScriptEnabled: false });
  const cancel = () => { void context.close().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const missing = new Set();
    await context.route('**/*', async route => {
      const req = route.request(), url = req.url();
      if (url === origin && req.isNavigationRequest()) {
        return route.fulfill({ contentType: 'text/html;charset=utf-8', body: html,
          headers: { 'Content-Security-Policy': policy } });
      }
      const asset = url.startsWith(origin) && readAsset(url.slice(origin.length).split('?')[0]);
      if (asset) return route.fulfill(asset);
      missing.add(req.resourceType());
      return route.abort();
    });
    const page = await context.newPage();
    page.on('console', message => {
      if (message.type() === 'error' && /Content Security Policy|Refused to load/i.test(message.text())) missing.add('blocked');
    });
    page.setDefaultTimeout(6000);
    await page.setViewportSize({ width: viewports[0][0], height: viewports[0][1] });
    await page.goto(origin);
    if (await page.locator('link[rel="stylesheet"]').evaluateAll(links => links.some(link => !link.sheet))) {
      throw Error('Use local stylesheets in the HTML folder.');
    }
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}';
      document.head.append(style);
    });
    const views = [];
    for (const [width, height] of viewports) {
      signal?.throwIfAborted();
      await page.setViewportSize({ width, height });
      await page.evaluate(async () => {
        document.querySelectorAll('img').forEach(img => { img.loading = 'eager'; });
        await Promise.all([document.fonts.ready, ...Array.from(document.images, i => i.decode().catch(() => {}))]);
      });
      const facts = await page.evaluate(measure);
      if (facts.width !== width || facts.height !== height) throw Error('Viewport changed while measuring.');
      if (missing.size) throw Error('Some assets are unavailable. Keep images, fonts and CSS in the HTML folder.');
      const proof = await prove(facts);
      const image = await page.screenshot({ type: 'png', timeout: 5000 });
      if (missing.size) throw Error('Chrome blocked an asset in the offline preview. Use local assets.');
      views.push({ ...facts, ...proof, image: image.toString('base64') });
    }
    return views;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await context.close();
  }
}

export function pick(views, { width, x, y }) {
  const view = views.find(v => v.width === width);
  if (!view || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= width || y >= view.height) {
    throw Error('Point inside the page.');
  }
  const hit = b => b.x <= x * 1000 && x * 1000 < b.r && b.y <= y * 1000 && y * 1000 < b.b;
  const issue = view.issues.find(e => e.indices.some(i => hit(view.boxes[i])));
  if (!issue) throw Error('Point at a measured overlap or overflow.');
  const boxes = issue.indices.map(i => view.boxes[i]);
  const first = boxes.find(hit);
  if (boxes.some(b => b.group !== first.group) || first.group === 'body') {
    throw Error('Select controls in the same layout group. This fix would affect unrelated sections.');
  }
  const operations = first.display.includes('flex') || first.display.includes('grid')
    ? ['nav.wrap', 'row.stack', 'flow.reset'] : ['row.stack', 'flow.reset'];
  if (boxes.length === 1) operations.push('text.wrap');
  const body = {
    view: [view.width, view.height], failures: [issue.kind], solver: [view.z3, view.cvc5],
    layout: { display: first.display, navigation: first.nav },
    boxes: boxes.map(b => [b.tag, ...[b.x, b.y, b.r, b.b].map(n => Math.round(n / 1000))]),
    operations,
  };
  return { body, first, boxes, issue, view };
}

// The model selects an operation. It cannot supply CSS, selectors, file names or executable code.
export function stage(html, views, selection, proposal) {
  const { first, body } = selection;
  const { trigger, op } = proposal ?? {};
  if (!body.failures.includes(trigger) || !body.operations.includes(op)) throw Error('Rejected unknown layout operation.');
  const affected = views.filter(v => v.issues.some(e => e.indices.some(i => v.boxes[i].group === first.group)));
  const widest = Math.max(...affected.map(v => v.width));
  const scope = widest < 768 ? 767 : widest < 1024 ? 1023 : null;
  const parent = first.group, children = parent + ' > *';
  const declarations = {
    'nav.wrap': `${parent} { display: flex; flex-wrap: wrap; gap: 12px; }
${children} { margin-inline: 0; max-width: 100%; }`,
    'row.stack': `${parent} { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
${children} { margin: 0; max-width: 100%; }`,
    'flow.reset': `${children} { position: static; transform: none; margin: 0; }`,
    'text.wrap': `${first.id} { min-width: 0; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }`,
  };
  const rule = declarations[op];
  const css = scope ? `@media (max-width: ${scope}px) {\n  ${rule.replaceAll('\n', '\n  ')}\n}` : rule;
  const heads = [...html.matchAll(/<\/head\s*>/gi)];
  if (heads.length !== 1) throw Error('The page needs one closing </head> tag.');
  const at = heads[0].index;
  return { css, html: html.slice(0, at) + `<style>\n${css}\n</style>\n` + html.slice(at) };
}

export function verify(before, after) {
  if (before.length !== viewports.length || after.length !== before.length) throw Error('Missing viewport.');
  for (const [i, a] of before.entries()) {
    const b = after[i];
    if (a.width !== b.width || a.height !== b.height || b.width !== viewports[i][0] || b.height !== viewports[i][1] ||
        !b.boxes.length || a.boxes.length !== b.boxes.length || a.boxes.some((box, j) => box.id !== b.boxes[j].id)) {
      throw Error(`Visible elements changed at ${a.width}px. No changes written.`);
    }
    if (a.boxes.some((box, j) => box.interactive && box.b <= 1000 * a.height && b.boxes[j].b > 1000 * a.height)) {
      throw Error(`A visible control moved below the fold at ${a.width}px. No changes written.`);
    }
    if (b.issues.length || !b.checks || b.z3 !== 'unsat' || b.cvc5 !== 'unsat') {
      throw Error(`${a.width}px still fails · ${b.issues[0]?.kind ?? 'incomplete proof'}. No changes written.`);
    }
  }
}
