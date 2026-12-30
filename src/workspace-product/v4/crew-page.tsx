/**
 * A website or slide deck being built by a crew of agents, live on the Create board, drawn by hand.
 *
 * The page renders at desktop width (1280px) in a script-less iframe, scaled to the card. Each agent holds a pencil:
 * while it writes its section, it sketches a wireframe there; when the section arrives, it is swapped into the live
 * document hidden, and the agent's pencil draws every element of it in page order (an outline around each box,
 * image and button, a scribble along every line of text), revealing each one as its stroke completes.
 *
 * The drawing is imperative (one requestAnimationFrame loop writing SVG paths and pencil transforms), not React
 * state, so a few hundred strokes stay smooth. Strokes live in page coordinates; the overlay SVG shares the page's
 * coordinate space through its viewBox, so it scales with the card and the canvas zoom.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CreateItem } from './desktop';

const PAGE_W = 1280;
const COLORS = ['#10a37f', '#d97757', '#3b82f6', '#e8a317'];
const SVG_NS = 'http://www.w3.org/2000/svg';
/** Hidden until the pencil reaches it; `visibility` (unlike opacity) lets a child show inside a revealed parent. */
const INK_CSS = '[data-ink]{visibility:hidden}[data-ink].inked{visibility:visible;animation:islx-ink .4s ease-out}@keyframes islx-ink{from{opacity:0}to{opacity:1}}';
type Box = { x: number; y: number; w: number; h: number };
type Pt = { x: number; y: number };

/* ---------------- Strokes ---------------- */

const jit = (n: number) => (Math.random() - 0.5) * n;
const f = (n: number) => n.toFixed(1);
/** A hand-drawn rectangle: wobbly sides, the end overshooting the start a little. */
function sketchRect(b: Box, wob = 2): string {
  const pts: Pt[] = [];
  const side = (ax: number, ay: number, bx: number, by: number) => {
    for (let k = 0; k < 3; k++) pts.push({ x: ax + ((bx - ax) * k) / 3 + jit(wob), y: ay + ((by - ay) * k) / 3 + jit(wob) });
  };
  const { x, y, w, h } = b;
  side(x - 3, y, x + w, y); side(x + w, y, x + w, y + h); side(x + w, y + h, x, y + h); side(x, y + h, x, y);
  pts.push({ x: x + Math.min(14, w / 4), y: y + jit(wob) });
  return `M${pts.map((p) => `${f(p.x)} ${f(p.y)}`).join(' L')}`;
}
/** A scribble along one line of text: a tight zigzag at x-height, like a pencil roughing in words. */
function scribble(b: Box): string {
  const amp = Math.max(2, Math.min(9, b.h * 0.22));
  const mid = b.y + b.h * 0.55;
  const step = Math.max(5, Math.min(11, b.h * 0.45));
  let d = `M${f(b.x)} ${f(mid)}`;
  for (let x = b.x + step, up = true; x < b.x + b.w; x += step, up = !up) d += ` L${f(x + jit(2))} ${f(mid + (up ? -amp : amp) + jit(1.5))}`;
  return d;
}
const cross = (b: Box) => `M${f(b.x + 4)} ${f(b.y + 4)} L${f(b.x + b.w - 4)} ${f(b.y + b.h - 4)} M${f(b.x + b.w - 4)} ${f(b.y + 4)} L${f(b.x + 4)} ${f(b.y + b.h - 4)}`;

interface Task { readonly d: string; readonly ink: boolean; readonly speed: number; readonly reveal?: Element; readonly section: string }

/** What a pencil draws for one element of a finished section. */
function strokesFor(el: Element, win: Window): string[] {
  const r = el.getBoundingClientRect();
  if (r.width < 3 || r.height < 3) return [];
  const box = { x: r.left, y: r.top, w: r.width, h: r.height };
  const out: string[] = [];
  const cs = win.getComputedStyle(el);
  const tag = el.tagName.toLowerCase();
  const painted = (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') || cs.backgroundImage !== 'none'
    || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0 || cs.boxShadow !== 'none';
  if (tag === 'img' || tag === 'svg' || tag === 'video' || tag === 'canvas') { out.push(sketchRect(box), cross(box)); return out; }
  if (painted || tag === 'button' || tag === 'input' || tag === 'hr') out.push(sketchRect(box, box.w > 600 ? 3 : 2));
  // Text written directly in this element: one scribble per rendered line.
  const range = el.ownerDocument.createRange();
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType !== 3 || !node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    for (const line of Array.from(range.getClientRects())) if (line.width > 2) out.push(scribble({ x: line.left, y: line.top, w: line.width, h: line.height }));
  }
  return out;
}

/** Marks every element of a freshly inserted section hidden-until-drawn; returns the drawing tasks in page order. */
function inkSection(section: HTMLElement, win: Window): Task[] {
  const tasks: Task[] = [];
  for (const el of [section, ...Array.from(section.querySelectorAll('*'))]) {
    const tag = el.tagName.toLowerCase();
    if (tag !== 'svg' && el.parentElement?.closest('svg')) { el.removeAttribute('data-ink'); continue; } // drawn with its <svg>
    if (tag === 'style' || tag === 'br') { el.removeAttribute('data-ink'); continue; }
    const d = strokesFor(el, win);
    if (d.length === 0 && el !== section) { el.removeAttribute('data-ink'); continue; } // inherits its parent's reveal
    d.forEach((path, n) => tasks.push({ d: path, ink: true, speed: 0, section: section.id, ...(n === d.length - 1 ? { reveal: el } : {}) }));
    if (d.length === 0) tasks.push({ d: `M${f(section.getBoundingClientRect().left)} ${f(section.getBoundingClientRect().top)}`, ink: true, speed: 0, reveal: el, section: section.id });
  }
  // Pace the whole section to 4–10s however much is on it.
  const total = tasks.reduce((s, t) => s + t.d.length, 0);
  const speed = Math.max(0.9, total / 9000);
  return tasks.map((t) => ({ ...t, speed }));
}

/** A rough wireframe of a section still being written: headline, copy, a button, an image box. */
function wireframe(b: Box, slide: boolean): Task[] {
  const g = (d: string): Task => ({ d, ink: false, speed: 0.35, section: '' });
  if (b.h < 140) { // a header or footer band
    const y = b.y + b.h / 2;
    return [g(scribble({ x: b.x + 60, y: y - 10, w: 90, h: 20 })), ...[0, 1, 2].map((k) => g(scribble({ x: b.x + b.w - 420 + k * 110, y: y - 7, w: 70, h: 14 }))), g(sketchRect({ x: b.x + b.w - 150, y: y - 18, w: 100, h: 36 }))];
  }
  const pad = slide ? 90 : 80;
  const left = b.x + pad;
  const top = b.y + Math.min(90, b.h * 0.18);
  const colW = Math.min(520, b.w * 0.42);
  const lines = [0, 1].map((k) => g(scribble({ x: left, y: top + k * 56, w: colW * (k ? 0.7 : 0.95), h: 46 })));
  const copy = [0, 1, 2].map((k) => g(scribble({ x: left, y: top + 140 + k * 26, w: colW * (k === 2 ? 0.6 : 0.92), h: 18 })));
  const btn = g(sketchRect({ x: left, y: top + 240, w: 150, h: 46 }));
  const imgBox = { x: b.x + b.w - pad - colW, y: top - 10, w: colW, h: Math.min(b.h - 120, 340) };
  return [...lines, ...copy, btn, g(sketchRect(imgBox)), g(cross(imgBox))];
}

/* ---------------- Component ---------------- */

export function CrewPage({ item, width }: { readonly item: CreateItem; readonly width: number }) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const svg = useRef<SVGSVGElement | null>(null);
  const pens = useRef<HTMLDivElement | null>(null);
  const scale = width / PAGE_W;
  const [doc, setDoc] = useState<string | null>(item.html ?? null);
  useEffect(() => { if (!doc && item.html) setDoc(item.html); }, [doc, item.html]);
  const [height, setHeight] = useState(item.kind === 'slides' ? 800 : 900);
  const build = item.build;
  const agents = build?.agents ?? ['Codex'];
  const color = (name: string) => COLORS[Math.max(0, agents.indexOf(name)) % COLORS.length]!;

  // Live view for the drawing loop.
  const live = useRef({ item, agents, height });
  live.current = { item, agents, height };
  const queues = useRef(new Map<string, Task[]>());
  const wake = useRef<() => void>(() => undefined);

  const box = (id: string): Box | null => {
    const r = frame.current?.contentDocument?.getElementById(id)?.getBoundingClientRect();
    return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  };
  const measure = () => {
    const d = frame.current?.contentDocument;
    if (d?.body) setHeight(Math.max(200, d.documentElement.scrollHeight));
  };
  // Swap in sections that changed since the last poll. A placeholder replaced while the crew works is drawn in.
  const sync = () => {
    const d = frame.current?.contentDocument;
    const win = frame.current?.contentWindow;
    if (!d?.body || !win || !item.html) return;
    if (!d.getElementById('islx-ink')) { const s = d.createElement('style'); s.id = 'islx-ink'; s.textContent = INK_CSS; d.head.append(s); }
    const fresh = new DOMParser().parseFromString(item.html, 'text/html');
    for (const el of Array.from(fresh.body.children)) {
      const old = el.id ? d.getElementById(el.id) : null;
      if (!old || old.outerHTML === el.outerHTML) continue;
      const next = d.importNode(el, true) as HTMLElement;
      const drawIn = old.classList.contains('islx-pending') && !next.classList.contains('islx-pending');
      if (drawIn) for (const n of [next, ...Array.from(next.querySelectorAll('*'))]) n.setAttribute('data-ink', '');
      old.replaceWith(next);
      if (drawIn) {
        const agent = build?.sections.find((s) => s.id === el.id)?.agent ?? agents[0]!;
        // The agent drops its sketch of this section and inks the real thing, after any section it is still inking.
        const q = (queues.current.get(agent) ?? []).filter((t) => t.ink);
        queues.current.set(agent, [...q, ...inkSection(next, win)]);
        clearSketch(el.id);
      }
    }
    measure();
    wake.current();
  };
  useEffect(sync, [item.html]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Fades out the wireframe sketched over a section. */
  const clearSketch = (section: string) => {
    svg.current?.querySelectorAll<SVGPathElement>(`path[data-sketch="${CSS.escape(section)}"]`).forEach((p) => {
      p.style.transition = 'opacity .35s'; p.style.opacity = '0';
      setTimeout(() => p.remove(), 400);
    });
  };

  // The drawing loop: each agent's pencil works through its queue; with nothing to ink, it sketches its section.
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    type Pen = { at: Pt; task: Task | null; path: SVGPathElement | null; len: number; t: number; hop: { from: Pt; t: number } | null; sketched: string | null; idle: number };
    const state = new Map<string, Pen>();
    let raf = 0;
    let last = performance.now();
    const pen = (name: string): Pen => {
      let p = state.get(name);
      if (!p) { p = { at: { x: PAGE_W + 60, y: 120 }, task: null, path: null, len: 0, t: 0, hop: null, sketched: null, idle: 0 }; state.set(name, p); }
      return p;
    };
    const penEl = (name: string) => pens.current?.querySelector<HTMLElement>(`[data-agent="${CSS.escape(name)}"]`);
    const start = (name: string, p: Pen, task: Task) => {
      const el = document.createElementNS(SVG_NS, 'path');
      el.setAttribute('d', task.d);
      el.setAttribute('stroke', task.ink ? color(name) : '#a1a1aa');
      // Page units: about 2px (ink) and 1.5px (sketch) on the card at its default size.
      el.setAttribute('stroke-width', f((task.ink ? 2 : 1.5) / scale));
      el.setAttribute('fill', 'none');
      el.setAttribute('stroke-linecap', 'round');
      el.setAttribute('stroke-linejoin', 'round');
      el.setAttribute('opacity', task.ink ? '0.95' : '0.55');
      if (!task.ink) el.setAttribute('data-sketch', task.section);
      svg.current!.append(el);
      const len = Math.max(1, el.getTotalLength());
      el.style.strokeDasharray = `${len}`;
      el.style.strokeDashoffset = `${len}`;
      const s = el.getPointAtLength(0);
      p.task = task; p.path = el; p.len = len; p.t = 0; p.hop = { from: { ...p.at }, t: 0 };
      p.at = { x: s.x, y: s.y };
    };
    const finish = (p: Pen) => {
      const { task, path } = p;
      if (task?.reveal) task.reveal.classList.add('inked');
      if (task?.ink && path) { // ink strokes fade once their element shows
        setTimeout(() => { path.style.transition = 'opacity .6s'; path.style.opacity = '0'; setTimeout(() => path.remove(), 650); }, 250);
      }
      p.task = null; p.path = null;
    };

    const tick = (now: number) => {
      const dt = Math.min(48, now - last); last = now;
      const { item: it, agents: names } = live.current;
      const working = new Map((it.build?.sections ?? []).filter((s) => s.status === 'working' && s.agent).map((s) => [s.agent!, s.id]));
      let busy = false;
      for (const name of names) {
        const p = pen(name);
        const q = queues.current.get(name) ?? [];
        if (!p.task) {
          const next = q.shift();
          if (next) start(name, p, next);
          else if (it.status === 'running' && (working.get(name) || (!it.build && name === names[0]))) {
            // Sketch the section it is writing (or, before the plan, the page's first screen), once per section.
            const id = working.get(name) ?? '';
            const b = id ? box(id) : { x: 0, y: 0, w: PAGE_W, h: 620 };
            const key = id || 'plan';
            if (b && p.sketched !== key) {
              p.sketched = key;
              queues.current.set(name, wireframe(b, it.kind === 'slides').map((t) => ({ ...t, section: key })));
              continue;
            }
            // Still writing: keep working the sketch with light passes (capped, so it never turns into a smudge).
            if (b && (svg.current?.querySelectorAll(`path[data-sketch="${CSS.escape(key)}"]`).length ?? 99) < 28) {
              const w = 80 + Math.random() * Math.min(360, b.w * 0.4);
              const x = b.x + 60 + Math.random() * Math.max(10, b.w - w - 120);
              const y = b.y + 30 + Math.random() * Math.max(10, b.h - 70);
              queues.current.set(name, [{ d: scribble({ x, y, w, h: 14 + Math.random() * 18 }), ink: false, speed: 0.3, section: key }]);
              continue;
            }
          }
        }
        const el = penEl(name);
        if (p.task && p.path) {
          busy = true; p.idle = 0;
          if (reduced) { p.path.style.strokeDashoffset = '0'; finish(p); continue; }
          if (p.hop) { // pen up: glide to the stroke's start
            p.hop.t = Math.min(1, p.hop.t + dt / 140);
            const e = p.hop.t * (2 - p.hop.t);
            const s = p.path.getPointAtLength(0);
            const x = p.hop.from.x + (s.x - p.hop.from.x) * e; const y = p.hop.from.y + (s.y - p.hop.from.y) * e;
            p.at = { x, y };
            if (p.hop.t >= 1) p.hop = null;
          } else {
            p.t = Math.min(1, p.t + (dt * p.task.speed) / p.len);
            p.path.style.strokeDashoffset = `${p.len * (1 - p.t)}`;
            const tip = p.path.getPointAtLength(p.len * p.t);
            p.at = { x: tip.x, y: tip.y };
            if (p.t >= 1) finish(p);
          }
        } else p.idle += dt;
        if (el) {
          const shown = p.task !== null || p.idle < 900 || working.has(name) || (!it.build && it.status === 'running' && name === names[0]);
          el.style.opacity = shown ? '1' : '0';
          el.style.transform = `translate(${p.at.x * scale}px, ${p.at.y * scale}px)`;
        }
        if ((queues.current.get(name)?.length ?? 0) > 0) busy = true;
      }
      if (it.status === 'running') busy = true;
      // All drawn: make sure nothing is left hidden (e.g. a section that arrived while the board was elsewhere).
      if (!busy) frame.current?.contentDocument?.querySelectorAll('[data-ink]:not(.inked)').forEach((n) => n.classList.add('inked'));
      raf = busy ? requestAnimationFrame(tick) : 0;
    };
    wake.current = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };
    wake.current();
    return () => { cancelAnimationFrame(raf); raf = 0; wake.current = () => undefined; };
  }, [scale]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (build) clearSketch('plan'); wake.current(); }, [item.status, build]); // eslint-disable-line react-hooks/exhaustive-deps

  const progress = build ? `${build.sections.filter((s) => s.status === 'done').length}/${build.sections.length} ${item.kind === 'slides' ? 'slides' : 'sections'}` : 'Planning the design';
  const working = new Map((build?.sections ?? []).filter((s) => s.status === 'working' && s.agent).map((s) => [s.agent!, s.title]));
  return (
    <div className="cw-page" style={{ height: height * scale }}>
      {doc ? (
        <iframe
          ref={frame}
          key={item.id}
          className="cw-frame"
          title={build?.title ?? item.prompt}
          // Same-origin so the board can patch, measure and draw sections; no allow-scripts, so nothing in it runs.
          sandbox="allow-same-origin"
          srcDoc={doc}
          onLoad={sync}
          style={{ width: PAGE_W, height, transform: `scale(${scale})` }}
        />
      ) : <div className="cw-paper" />}
      <svg ref={svg} className="cw-ink" viewBox={`0 0 ${PAGE_W} ${height}`} preserveAspectRatio="xMinYMin meet" aria-hidden="true" />
      <div ref={pens} className="cw-pens" aria-hidden="true">
        {agents.map((name) => (
          <div key={name} className="cw-pencil" data-agent={name} style={{ '--c': color(name) } as CSSProperties}>
            <svg width="26" height="26" viewBox="0 0 26 26">
              <path className="body" d="M5.2 16.8 17.6 4.4a2.2 2.2 0 0 1 3.1 0l.9.9a2.2 2.2 0 0 1 0 3.1L9.2 20.8z" />
              <path className="band" d="m16.2 5.8 4 4" />
              <path className="wood" d="M5.2 16.8 9.2 20.8 3 23z" />
              <path className="lead" d="M3.9 20.7 5.3 22.1 3 23z" />
            </svg>
            <span>{working.get(name) ? `${name} · ${working.get(name)}` : name}</span>
          </div>
        ))}
      </div>
      {item.status === 'running' ? <span className="cw-status">{progress}</span> : null}
    </div>
  );
}

/**
 * A website the art director built (electron/creative-site.ts): its first screen at the inspector's desktop width,
 * scaled to the card, live. Scripts run so the motion layer shows; no same-origin, so the page cannot reach the board.
 */
const SITE_W = 1440;
const SITE_H = 900;
export function SitePage({ item, src, width }: { readonly item: CreateItem; readonly src: string; readonly width: number }) {
  const scale = width / SITE_W;
  return (
    <div className="cw-page" style={{ height: SITE_H * scale }}>
      {item.status === 'done' && src ? (
        <iframe key={item.id} className="cw-frame cw-live" title={item.prompt} sandbox="allow-scripts" src={src} style={{ width: SITE_W, height: SITE_H, transform: `scale(${scale})` }} />
      ) : <div className="cw-paper" />}
      {item.status === 'running' ? <span className="cw-status">{item.site?.stage ?? 'Art-directing and building'}{item.site && item.site.round > 1 ? ` · round ${item.site.round}` : ''}</span> : null}
    </div>
  );
}
