import { describe, expect, it } from 'vitest';
import { buildCrew, cleanSection, parsePlan } from '../electron/creative-crew';

const plan = JSON.stringify({
  title: 'NOIR', css: ':root{--ink:#111}<style>@import url(x);',
  sections: [{ id: 'Header', title: 'Header', brief: 'nav' }, { id: 'header', title: 'Hero', brief: 'hero' }, { id: 'footer', title: 'Footer', brief: 'f' }],
});

describe('agent crew', () => {
  it('parses the plan with unique ids and safe css', () => {
    const p = parsePlan('```json\n' + plan + '\n```', 'site', 'x');
    expect(p.sections.map((s) => s.id)).toEqual(['header', 'hero', 'footer']);
    expect(p.css).not.toMatch(/@import|<style/);
  });

  it('keeps one section, forces its id and strips active content', () => {
    const html = cleanSection('Sure:\n<section id="wrong" class="a" onclick="x()"><script>bad()</script><a href="javascript:x">y</a></section> trailing', 'hero');
    expect(html).toBe('<section id="hero" class="a"><a href="#">y</a></section>');
  });

  it('builds every section in parallel and survives one failure', async () => {
    const seen: string[] = [];
    const progress: number[] = [];
    const agent = (name: string, fail = false) => ({
      name,
      run: async (p: string) => {
        const id = /Build only #([\w-]+)/.exec(p)![1]!;
        seen.push(`${name}:${id}`);
        if (fail) throw new Error('nope');
        return `<section><h2>${id}</h2></section>`;
      },
    });
    const { build, html } = await buildCrew({
      format: 'site', prompt: 'x', planner: async () => plan, agents: [agent('A'), agent('B', true)],
      cancel: new AbortController().signal, onProgress: (b) => progress.push(b.sections.filter((s) => s.status === 'done').length),
    });
    expect(seen).toHaveLength(3);
    expect(build.sections.filter((s) => s.status === 'failed')).toHaveLength(1);
    expect(html).toContain('<section id="header"><h2>header</h2></section>');
    expect(html).toMatch(/class="islx-pending" data-state="failed"/);
    expect(Math.max(...progress)).toBe(2);
  });
});
