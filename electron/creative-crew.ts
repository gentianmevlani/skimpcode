/**
 * A crew of agents building one website or slide deck together.
 *
 * One planner call sets the shared ground: the design system (CSS tokens and reusable classes) and the section
 * list with ids and briefs. Then each agent takes the next open section, writes only that section against the
 * shared system and the full plan (so nav links, wording and styling line up), and hands it back. The page is
 * reassembled after every section, so the board shows it filling in.
 *
 * No Electron here: runners are injected, which keeps it testable.
 */
export type CrewFormat = 'site' | 'slides';
export type CrewStatus = 'queued' | 'working' | 'done' | 'failed';
export interface CrewSection { readonly id: string; readonly title: string; readonly brief: string; status: CrewStatus; agent?: string; html?: string }
export interface CrewBuild { readonly title: string; readonly css: string; readonly agents: readonly string[]; readonly sections: CrewSection[] }
export type CrewRunner = (prompt: string, cancel: AbortSignal) => Promise<string>;
export interface CrewAgent { readonly name: string; readonly run: CrewRunner }

const unfence = (text: string, lang: string) => (new RegExp('```(?:' + lang + ')?\\s*([\\s\\S]*?)```').exec(text)?.[1] ?? text).trim();
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const slug = (s: string, n: number) => (s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'section') + (n ? `-${n}` : '');

export function planPrompt(format: CrewFormat, prompt: string): string {
  const what = format === 'site'
    ? 'a single-page website. 5 to 7 sections, in page order: a header with navigation first, a footer last.'
    : 'a slide deck. 6 to 10 slides, each 1280×720: a title slide first, a closing slide last.';
  return `You are the lead designer of a small crew that will build ${what}
Brief: ${prompt}

Plan it so several people can each build one section in parallel and it still reads as one piece. Reply with only JSON:
{"title": string,
 "css": string — the shared stylesheet every section uses: :root variables (colors, font stack, type scale, spacing, radius, shadow), element defaults (body, h1-h4, p, a, img), and reusable classes (.container, .btn, .btn-primary, .card, .grid, .eyebrow, .muted, .tag and any others the design needs). A distinctive, modern look that fits the brief; no external fonts or images; under 5000 characters,
 "sections": [{"id": short kebab-case id, "title": string, "brief": what it contains, its exact headline and key copy, and how it looks}]}
Do not create any files.`;
}

export function parsePlan(text: string, format: CrewFormat, prompt: string): { title: string; css: string; sections: CrewSection[] } {
  let j: { title?: unknown; css?: unknown; sections?: unknown } = {};
  try { j = JSON.parse(unfence(text, 'json')) as typeof j; } catch { /* fall back below */ }
  const seen = new Set<string>();
  const sections = (Array.isArray(j.sections) ? j.sections : []).slice(0, 12).flatMap((s: { id?: unknown; title?: unknown; brief?: unknown }) => {
    const title = typeof s?.title === 'string' ? s.title.slice(0, 80) : '';
    if (!title) return [];
    let id = slug(typeof s.id === 'string' ? s.id : title, 0);
    for (let n = 1; seen.has(id); n++) id = slug(title, n === 1 ? 0 : n);
    seen.add(id);
    return [{ id, title, brief: typeof s.brief === 'string' ? s.brief.slice(0, 800) : title, status: 'queued' as const }];
  });
  if (sections.length < 2) throw new Error('The plan had no sections.');
  return {
    title: typeof j.title === 'string' && j.title.trim() ? j.title.slice(0, 100) : prompt.slice(0, 60),
    css: typeof j.css === 'string' ? sanitizeCss(j.css).slice(0, 12_000) : '',
    sections: format === 'slides' ? sections.slice(0, 10) : sections,
  };
}

export function sectionPrompt(format: CrewFormat, prompt: string, build: CrewBuild, me: CrewSection, agent: string): string {
  const others = build.sections.map((s) => `- #${s.id} "${s.title}"${s.id === me.id ? '  ← YOURS' : ''}: ${s.brief}`).join('\n');
  const frame = format === 'slides'
    ? 'It is one slide: the section is exactly 1280×720 (already sized), so everything must fit inside it with comfortable margins; no scrolling.'
    : 'It is one full-width band of the page; use .container for the content width.';
  return `You are ${agent}, one of ${build.agents.length} designers building "${build.title}" together (${format === 'site' ? 'a website' : 'a slide deck'}).
Brief for the whole piece: ${prompt}

The shared stylesheet is already on the page; build on it rather than restyling from scratch:
${build.css}

The full plan (the others are building their sections at the same time):
${others}

Build only #${me.id}. ${frame}
Reply with only one HTML element: <section id="${me.id}">…</section>. Use the shared classes and CSS variables so it matches the rest. If you need more styles, put one <style> inside your section with every selector starting with #${me.id}. Navigation links point at the other sections' ids (#id). No scripts, no event handlers, no external images or fonts: use CSS, gradients and inline SVG. Write real, specific copy, never lorem ipsum. Do not create any files.`;
}

/** Strips what a sandboxed preview would block anyway, so the saved file is safe to open in a browser. */
const stripActive = (html: string) => html
  .replace(/<(script|iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, '')
  .replace(/<\/?(script|iframe|object|embed|link|meta|base)\b[^>]*>/gi, '')
  .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  .replace(/(href|src|action)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1="#"');
const sanitizeCss = (css: string) => css.replace(/<\/?style[^>]*>/gi, '').replace(/@import[^;]+;/gi, '').replace(/expression\s*\(/gi, '');

/** The one <section> an agent returned, with its id forced to the planned one. */
export function cleanSection(text: string, id: string): string {
  const raw = unfence(text, 'html');
  const at = raw.search(/<section\b/i);
  const end = raw.toLowerCase().lastIndexOf('</section>');
  if (at < 0 || end < at) throw new Error('No <section> in the reply.');
  const html = stripActive(raw.slice(at, end + '</section>'.length));
  return html.replace(/^<section\b([^>]*)>/i, (_m, attrs: string) => `<section id="${id}"${attrs.replace(/\sid\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, '')}>`);
}

/** SkimpCode's own layer under the crew's styles: slide sizing and the placeholders of sections still being built. */
const CREW_CSS = `
html{scroll-behavior:smooth}
body.islx-slides{margin:0;padding:40px 0;background:#18181b}
body.islx-slides>section{position:relative;box-sizing:border-box;width:1280px;height:720px;margin:0 auto 40px;overflow:hidden}
.islx-pending{position:relative;min-height:420px;display:grid;place-items:center}
body.islx-slides>.islx-pending{min-height:0}
.islx-pending span{font:500 14px/1.4 system-ui,sans-serif;opacity:.5}`;

export function assemble(build: CrewBuild, format: CrewFormat): string {
  const body = build.sections.map((s) => s.html ?? `<section id="${s.id}" class="islx-pending" data-state="${s.status}">${s.status === 'failed' ? `<span>${esc(s.title)} · failed</span>` : ''}</section>`).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(build.title)}</title>
<style>${build.css}</style>
<style>${CREW_CSS}</style>
</head><body class="islx-${format}">
${body}
</body></html>`;
}

/** Plans, then lets every agent pull the next open section until all are built. `onProgress` fires on every change. */
export async function buildCrew(opts: {
  readonly format: CrewFormat;
  readonly prompt: string;
  readonly planner: CrewRunner;
  readonly agents: readonly CrewAgent[];
  readonly cancel: AbortSignal;
  readonly onProgress: (build: CrewBuild, html: string) => void;
}): Promise<{ build: CrewBuild; html: string }> {
  const { format, prompt, agents, cancel } = opts;
  const plan = parsePlan(await opts.planner(planPrompt(format, prompt), cancel), format, prompt);
  const build: CrewBuild = { ...plan, agents: agents.map((a) => a.name) };
  const report = () => opts.onProgress(build, assemble(build, format));
  report();
  const queue = [...build.sections];
  await Promise.all(agents.map(async (agent) => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      if (cancel.aborted) throw new Error('Cancelled.');
      s.status = 'working'; s.agent = agent.name;
      report();
      try {
        s.html = cleanSection(await agent.run(sectionPrompt(format, prompt, build, s, agent.name), cancel), s.id);
        s.status = 'done';
      } catch (err) {
        if (cancel.aborted) throw err;
        s.status = 'failed';
      }
      report();
    }
  }));
  if (!build.sections.some((s) => s.status === 'done')) throw new Error('No section was built.');
  return { build, html: assemble(build, format) };
}
