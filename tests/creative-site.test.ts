import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSite, checkSite, juryScore, NOT_JUDGED, type InspectReport, type JuryCard } from '../electron/creative-site';

const decl = {
  name: 'Saltmere', skeleton: 'sable-table', idea: 'The harbour is the clock.', live_thing: 'tide line', primary_action: 'Book',
  sections: [{ id: 'hero', heading: 'Saltmere' }, { id: 'menu', heading: 'Menu' }, { id: 'visit', heading: 'Visit' }],
};
const html = '<section id="hero"></section><section id="menu"></section><section id="visit"></section>';
const report = (fails = 0, pictures = 6, moving = 16): InspectReport => ({
  findings: Array.from({ length: fails }, (_, n) => ({ level: 'FAIL' as const, id: `f${n}`, width: 390, message: 'Overflow.', fix: 'Wrap it.' })),
  viewports: [{ width: 390 }, { width: 1440, motion: { elements: moving }, metrics: { page: { realPictures: pictures - 1, uiPictures: 1 } } }],
});

const card = (overall: number, extra: Partial<JuryCard> = {}): JuryCard => ({
  design: overall, usability: overall, creativity: overall, content: overall, seen: 'a tide line', caps: [], problems: ['The hero reads as a kit: change the concept.'], ...extra,
});
const known = new Set(['sable-table']);
/** A showcase catalogue with the one skeleton the declaration names. */
const showcases = () => { const d = mkdtempSync(join(tmpdir(), 'islx-showcases-')); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'index.json'), JSON.stringify([{ id: 'sable-table' }])); return d; };
const judged = (overall: number, extra: Partial<JuryCard> = {}) => ({ score: juryScore(card(overall, extra)), card: card(overall, extra) });
const juror = (scores: number[]) => async () => JSON.stringify(card(scores.shift() ?? 1));

describe('site contract', () => {
  it('ships a page that meets every invariant and the jury bar', () => {
    expect(checkSite(decl, html, report(), known, judged(7.5))).toEqual([]);
  });

  it('asks for the jury only once everything measured holds', () => {
    expect(checkSite(decl, html, report(), known)).toEqual([NOT_JUDGED]);
    expect(checkSite(decl, html, report(1), known)).toEqual(['[f0] at 390 px: Overflow. Fix: Wrap it.']);
  });

  it('turns a low jury score into the juror findings', () => {
    const v = checkSite(decl, html, report(), known, judged(6.4, { caps: ['design ≤ 6.5: eyebrow labels'] }));
    expect(v[0]).toMatch(/^The jury scored it 6\.4 .*ships at 7\.5/);
    expect(v).toContain('Cap applied: design ≤ 6.5: eyebrow labels');
    expect(v).toContain('Jury: The hero reads as a kit: change the concept.');
  });

  it('does the weighted arithmetic itself and clamps scores', () => {
    expect(juryScore({ ...card(0), design: 9, usability: 7, creativity: 6, content: 20 }).overall).toBe(7.9);
    expect(juryScore({ ...card(0), design: -3, usability: Number.NaN, creativity: 1, content: 1 }).overall).toBe(1);
  });

  it('names each broken rule and each inspector FAIL', () => {
    const v = checkSite({ ...decl, idea: '', sections: decl.sections.slice(0, 2) }, html.replace('id="menu"', ''), report(1, 2, 3), known);
    expect(v.some((s) => s.includes('idea != ""'))).toBe(true);
    expect(v.some((s) => s.includes('sections.length >= 3'))).toBe(true);
    expect(v.some((s) => s.includes('sections_missing == 0'))).toBe(true);
    expect(v.some((s) => s.includes('pictures >= 6'))).toBe(true);
    expect(v.some((s) => s.includes('moving >= 16'))).toBe(true);
    expect(v).toContain('[f0] at 390 px: Overflow. Fix: Wrap it.');
    expect(v.some((s) => s.includes('inspector_fails'))).toBe(false);
  });

  it('requires a skeleton from the showcase catalogue', () => {
    expect(checkSite({ ...decl, skeleton: 'made-up' }, html, report(), known)).toEqual(['Site breaks the rule `(skeleton_known == true)`.']);
  });

  it('rejects a missing or mistyped declaration', () => {
    expect(checkSite(null, html, report(), known)).toEqual(['site.json is missing or is not a JSON object.']);
    expect(checkSite({ ...decl, name: 5 }, html, report(), known)[0]).toMatch(/Site\.name must be text/);
  });
});

describe('buildSite', () => {
  it('starts from a blank page when there is no showcase catalogue', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'islx-site-'));
    const prompts: string[] = [];
    const build = await buildSite({
      dir, prompt: 'a harbour restaurant', skill: '/skill', showcases: mkdtempSync(join(tmpdir(), 'islx-no-showcases-')), cancel: new AbortController().signal, onProgress: () => {},
      agent: async (prompt) => {
        prompts.push(prompt);
        writeFileSync(join(dir, 'index.html'), html);
        writeFileSync(join(dir, 'site.json'), JSON.stringify({ ...decl, skeleton: 'blank' }));
        return 'ok';
      },
      inspect: async () => report(),
      juror: juror([8]),
    });
    expect(prompts[0]).toContain('Start from a blank ./index.html');
    expect(prompts[0]).not.toContain('index.json');
    expect(build).toMatchObject({ verdict: 'SHIP', violations: [] });
  });

  it('repairs until it ships', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'islx-site-'));
    const rounds: number[] = [];
    const build = await buildSite({
      dir, prompt: 'a harbour restaurant', skill: '/skill', showcases: showcases(), cancel: new AbortController().signal, onProgress: () => {},
      agent: async (_p, _c, round) => {
        rounds.push(round);
        writeFileSync(join(dir, 'index.html'), html);
        writeFileSync(join(dir, 'site.json'), JSON.stringify(decl));
        return 'ok';
      },
      inspect: async () => report(rounds.length === 1 ? 2 : 0),
      juror: juror([8]),
    });
    expect(rounds).toEqual([1, 2]);
    expect(build).toMatchObject({ verdict: 'SHIP', round: 2, violations: [], jury: { overall: 8 } });
  });

  it('repairs on the jury verdict and skips the jury while the meter fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'islx-site-'));
    let judgedTimes = 0;
    const prompts: string[] = [];
    const scores = [6, 7.6];
    const build = await buildSite({
      dir, prompt: 'a harbour restaurant', skill: '/skill', showcases: showcases(), cancel: new AbortController().signal, onProgress: () => {},
      agent: async (p) => {
        prompts.push(p);
        writeFileSync(join(dir, 'index.html'), html);
        writeFileSync(join(dir, 'site.json'), JSON.stringify(decl));
        return 'ok';
      },
      inspect: async () => report(prompts.length === 1 ? 1 : 0),
      juror: async () => { judgedTimes++; return `Here: ${JSON.stringify(card(scores.shift()!))}`; },
    });
    expect(prompts).toHaveLength(3);
    expect(judgedTimes).toBe(2);
    expect(prompts[2]).toContain('Jury: The hero reads as a kit');
    expect(build).toMatchObject({ verdict: 'SHIP', round: 3, jury: { overall: 7.6 } });
  });

  it('stops with NO_SHIP when the juror gives no score', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'islx-site-'));
    const build = await buildSite({
      dir, prompt: 'x', skill: '/skill', showcases: showcases(), cancel: new AbortController().signal, onProgress: () => {},
      agent: async () => { writeFileSync(join(dir, 'index.html'), html); writeFileSync(join(dir, 'site.json'), JSON.stringify(decl)); return 'ok'; },
      inspect: async () => report(),
      juror: async () => 'I liked it.',
    });
    expect(build.verdict).toBe('NO_SHIP');
    expect(build.violations?.at(-1)).toMatch(/could not judge the page: the jury gave no usable score/);
  });

  it('restores the best page when a repair makes it worse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'islx-site-'));
    let n = 0;
    const build = await buildSite({
      dir, prompt: 'x', skill: '/skill', showcases: showcases(), cancel: new AbortController().signal, onProgress: () => {}, rounds: 2,
      agent: async () => {
        n++;
        writeFileSync(join(dir, 'index.html'), n === 1 ? html : '<p>worse</p>');
        writeFileSync(join(dir, 'site.json'), JSON.stringify(decl));
        return 'ok';
      },
      inspect: async () => report(n === 1 ? 1 : 2),
      juror: juror([]),
    });
    expect(build.verdict).toBe('NO_SHIP');
    expect(build.violations).toHaveLength(1);
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toBe(html);
  });
});


