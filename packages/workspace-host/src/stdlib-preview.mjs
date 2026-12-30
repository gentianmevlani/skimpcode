import { realpathSync } from 'node:fs';
import { readEditText } from './edit-atomic.mjs';
import { verifiedStdlib, previewGraph } from './stdlib.mjs';
import { scene } from './preview-scenes.mjs';
import { timeline, verifyTimelineRepair } from '../../compounding-engine/src/frontend/timeline.mjs';
import { detectSmtSolvers, runDualSmtSolver } from '../../prover-smt/solvers.mjs';
export { previewA3 } from './stdlib-a3.mjs';

function missingSolverMessage() {
  const { z3Available, cvc5Available } = detectSmtSolvers({ refresh: true });
  const missing = [...(z3Available ? [] : ['Z3']), ...(cvc5Available ? [] : ['cvc5'])].join(' and ');
  return missing
    ? `DUAL_SOLVER_UNAVAILABLE: Formal layout proofs require both Z3 and cvc5 solvers (${missing} not found on this Mac).`
    : 'DUAL_SOLVER_UNAVAILABLE';
}

function obligations() {
  const laws = [];
  const literal = (n) => {
    if (!Number.isSafeInteger(n)) throw Error('Invalid coordinate');
    return n < 0 ? '(- ' + -n + ')' : String(n);
  };
  return {
    le(_tag, x, y) {
      laws.push('(<= ' + literal(x) + ' ' + literal(y) + ')');
    },
    async solve() {
      if (!laws.length) throw Error('Empty proof');
      const smt = '(set-logic QF_LIA)\n(assert (not (and ' + laws.join(' ') + ')))\n(check-sat)\n';
      const { z3, cvc5 } = await runDualSmtSolver(smt, { timeoutMs: 2000 });
      if (!['sat', 'unsat'].includes(z3.status) || z3.status !== cvc5.status)
        throw Error(missingSolverMessage());
      return { z3: z3.status, cvc5: cvc5.status, verdict: z3.status === 'unsat' ? 'VERIFIED' : 'FALSIFIED' };
    },
  };
}
async function visual(item, rules, current) {
  if (
    !['story', 'board'].includes(item.kind) ||
    typeof item.title !== 'string' ||
    !item.title.trim() ||
    item.title.length > 120 ||
    (item.kind === 'board' &&
      (typeof item.status !== 'string' ||
        !item.status.trim() ||
        item.status.length > 300 ||
        !Number.isSafeInteger(item.total)))
  )
    throw Error('INVALID_SCENE');
  const { chromium } = await import('playwright-core');
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', timeout: 12000 });
  } catch (err) {
    throw Error(`CHROME_UNAVAILABLE: Visual layout previews require Google Chrome (${err instanceof Error ? err.message : String(err)}).`);
  }
  const images = [];
  try {
    const result = await verifyTimelineRepair(async (steps) => {
      if (!current()) throw Error('STALE');
      const page = await browser.newPage({ offline: true, serviceWorkers: 'block', acceptDownloads: false });
      try {
        page.setDefaultTimeout(4000);
        await page.route('**/*', (r) => r.abort());
        await page.setContent(scene(item, steps));
        return await timeline(page, item.kind, obligations, {
          snapshot: async (f) => {
            if (
              f.motion === 'no-preference' &&
              f.width === 390 &&
              (item.kind === 'story' ? f.pct === 50 : f.pct === 0 && f.count === 50 && f.state === 'closed')
            ) {
              images.push('data:image/png;base64,' + (await page.screenshot()).toString('base64'));
            }
          },
        });
      } finally {
        await page.close();
      }
    }, rules);
    if (!result.before.passed && !result.accepted) throw Error('UNVERIFIED_LAYOUT');
    const failures = result.before.frames.filter((f) => f.issues.length);
    return {
      images,
      states: result.before.frames.length,
      failures: failures.length,
      trace: failures.map(({ width, count, pct, motion, state, shape, issues }) => ({
        width,
        count,
        pct,
        motion,
        state,
        shape,
        issues,
      })),
      css: result.steps.map((x) => '+ ' + x.css).join('\n'),
    };
  } finally {
    await browser.close();
  }
}

// Only a fixed, data-only contract and explicitly listed local TS inputs can cross this boundary.
export async function previewStdlib(
  root,
  { enabled = false, canRead = () => true, current = () => true } = {},
) {
  if (enabled !== true || !current()) throw Error('PREVIEW_DISABLED');
  const pack = verifiedStdlib(),
    dir = realpathSync(root),
    reads = new Map();
  const read = (path) => {
    if (!current() || !canRead(path)) throw Error('AUTHORITY_DENIED');
    const value = readEditText(dir, path);
    if (value && value.length > 65536) throw Error('PREVIEW_TOO_LARGE');
    reads.set(path, value);
    return value;
  };
  const report = {
    mode: pack.mode,
    pack: pack.receiptId,
    operators: pack.operators.length,
    geometry: pack.a3.index.length,
    timeline: pack.timeline.length,
    writtenToDisk: false,
    modelCalls: 0,
    patch: '',
    images: [],
  };
  const raw = read('islx-preview.json');
  if (raw === null) return { ...report, code: 'NO_MANIFEST' };
  const spec = JSON.parse(raw);
  if (spec?.version !== 1 || (!spec.scene && !spec.graph)) throw Error('INVALID_MANIFEST');
  if (spec.graph) {
    const { files, entry } = spec.graph;
    if (
      !Array.isArray(files) ||
      files.length > 12 ||
      files.length < 2 ||
      !files.includes(entry) ||
      new Set(files).size !== files.length ||
      files.some(
        (p) =>
          typeof p !== 'string' ||
          p.length > 256 ||
          !/^([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.tsx?$/.test(p),
      )
    )
      throw Error('INVALID_GRAPH');
    const sources = new Map(files.map((p) => [p, read(p)]));
    if ([...sources.values()].some((s) => !s)) throw Error('SOURCE_UNAVAILABLE');
    const graph = await previewGraph(sources, entry, current);
    report.patch = graph.patch;
    report.stages = graph.stages;
  }
  if (spec.scene) {
    const { css, ...facts } = await visual(spec.scene, pack.timeline, current);
    Object.assign(report, facts);
    if (css) report.patch += '\nPreview styles\n' + css;
  }
  for (const [path, text] of reads) if (text !== read(path)) throw Error('STALE');
  return { ...report, code: report.patch ? 'PREVIEW' : 'ALREADY_PASSING' };
}
