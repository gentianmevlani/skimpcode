/* Charts and tables in a reply. One dataset, several views: every mark keeps its identity, so switching from columns to a
 * line, a ranking or a table moves the same marks instead of redrawing them. Areas, trends and gauges come from Home's
 * chart kit, so each theme draws them in its own hand. */
import { ChartArea, ChartBar, ChartColumn, ChartColumnStacked, ChartLine, ChartPie, ChevronDown, ChevronUp, Grid3x3, Table2 } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { chartToTable, columnFigures, isBlank, niceTicks, tableToChart, toTsv, type ChartData, type TableData } from './chat-data';
import { usePrefs } from './desktop';
import { Donut, Pill, type Tone } from './home/charts';
import { Gauge, inColumns, Plot, trendLine } from './home/chart-looks';
import './home/charts.css';
import { CopyButton } from './ui';

export type ChartKind = 'bar' | 'stacked' | 'line' | 'area' | 'hbar' | 'donut' | 'heatmap';
export type View = ChartKind | 'table';

const EASE = [0.2, 0.9, 0.25, 1] as const;
const VIEW: Readonly<Record<View, readonly [label: string, icon: typeof ChartBar]>> = {
  bar: ['Columns', ChartColumn], stacked: ['Stacked', ChartColumnStacked], line: ['Line', ChartLine], area: ['Area', ChartArea],
  hbar: ['Ranking', ChartBar], donut: ['Share', ChartPie], heatmap: ['Heat map', Grid3x3], table: ['Table', Table2],
};

/** The views this data reads well in: the one asked for, its near relatives, and always the table. */
export function viewsFor(d: ChartData, first: ChartKind): View[] {
  const many = d.series.length > 1;
  const positive = d.series.every((s) => s.values.every((v) => (v ?? 0) >= 0));
  const near: ChartKind[] = first === 'heatmap' ? [] : first === 'donut' ? ['hbar'] : many ? ['bar', ...(positive ? ['stacked' as const] : []), 'line'] : first === 'area' || first === 'line' ? ['area', 'line', 'bar'] : ['bar', 'hbar', 'line'];
  return [...new Set<View>([first, ...near, 'table'])];
}

/* ---------------- marks ---------------- */

interface Box { readonly x: number; readonly y: number; readonly w: number; readonly h: number; /** corner radii: tl, tr, br, bl */ readonly r: readonly [number, number, number, number] }

/** Always the same commands, so any mark can move into any other: a column into a point, a point into a bar. */
function shape({ x, y, w, h, r }: Box): string {
  const [a, b, c, d] = r.map((v) => Math.max(0.01, Math.min(v, w / 2, h / 2))) as [number, number, number, number];
  const f = (n: number) => n.toFixed(2);
  return `M${f(x)} ${f(y + a)} A${f(a)} ${f(a)} 0 0 1 ${f(x + a)} ${f(y)} L${f(x + w - b)} ${f(y)} A${f(b)} ${f(b)} 0 0 1 ${f(x + w)} ${f(y + b)} L${f(x + w)} ${f(y + h - c)} A${f(c)} ${f(c)} 0 0 1 ${f(x + w - c)} ${f(y + h)} L${f(x + d)} ${f(y + h)} A${f(d)} ${f(d)} 0 0 1 ${f(x)} ${f(y + h - d)} Z`;
}

const textWidth = (s: string) => s.length * 6.7; // ponytail: average glyph width at 11.5px; measure with canvas if labels ever collide
const clip = (s: string, room: number) => (textWidth(s) <= room ? s : `${s.slice(0, Math.max(1, Math.floor(room / 6.7) - 1))}…`);

function Plane({ d, kind, label }: { readonly d: ChartData; readonly kind: 'bar' | 'stacked' | 'line' | 'area' | 'hbar'; readonly label: string }) {
  const { theme, reduceMotion } = usePrefs();
  const still = (useReducedMotion() ?? false) || reduceMotion;
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(560);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const measure = () => { if (el.clientWidth) setW(el.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const n = d.labels.length;
  const k = d.series.length;
  const flat = kind === 'hbar';
  const curve = kind === 'line' || kind === 'area';
  const all = d.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const totals = d.labels.map((_, i) => d.series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const goal = d.goal && Number.isFinite(d.goal.value) ? d.goal : undefined;
  const reach = [...(kind === 'stacked' ? totals : all), ...(goal ? [goal.value] : [])];
  const top = Math.max(0, ...reach);
  const low = Math.min(...reach);
  // Lengths are read from zero. A line is read by its slope, so a narrow band (98.1–99.4%) may fill the plot.
  const zoomed = kind === 'line' && low > 0 && (top - low) / top < 0.3 && top > low;
  const ticks = niceTicks(zoomed ? low : Math.min(0, low), top || (low < 0 ? 0 : 1));
  const [lo, hi] = [ticks[0]!, ticks[ticks.length - 1]!];

  const lane = flat ? Math.max(30, k * 13 + 13) : 0;
  const pad = flat
    ? { l: Math.min(W * 0.38, Math.max(...d.labels.map(textWidth)) + 12), r: Math.max(...all.map((v) => textWidth(d.format(v)))) + 14, t: 2, b: 2 }
    : { l: Math.max(...ticks.map((t) => textWidth(d.format(t)))) + 12, r: 10, t: 22, b: 26 };
  const H = flat ? n * lane + pad.t + pad.b : 236;
  const plotW = Math.max(40, W - pad.l - pad.r);
  const plotH = H - pad.t - pad.b;
  const slot = plotW / n;
  const at = (i: number) => pad.l + slot * (i + 0.5);
  const y = (v: number) => pad.t + plotH - ((v - lo) / (hi - lo)) * plotH;
  const xv = (v: number) => pad.l + ((v - lo) / (hi - lo)) * plotW;
  const zero = Math.max(lo, 0);

  // Themes draw a lone area themselves; it needs every point and a zero floor.
  const signature = kind === 'area' && k === 1 && n > 1 && lo === 0 && !d.series[0]!.values.includes(null);
  const dots = curve && !signature && n <= 32;

  const mark = (si: number, i: number): Box => {
    const v = d.series[si]!.values[i] ?? null;
    if (flat) {
      const h = Math.min(16, (lane - 13) / k - 2 + (k === 1 ? 2 : 0));
      const cy = pad.t + lane * i + (lane - k * (h + 2) + 2) / 2 + si * (h + 2);
      const [a, b] = [xv(zero), xv(v ?? zero)];
      return { x: Math.min(a, b), y: cy, w: Math.abs(b - a), h, r: b >= a ? [0, 4, 4, 0] : [4, 0, 0, 4] };
    }
    if (curve) {
      const r = dots && v !== null ? 4 : 0;
      return { x: at(i) - r, y: y(v ?? zero) - r, w: r * 2, h: r * 2, r: [r, r, r, r] };
    }
    const w = kind === 'stacked' ? Math.min(24, slot * 0.62) : Math.min(24, Math.max(2, (slot * 0.72) / k - 2));
    if (kind === 'stacked') {
      const below = d.series.slice(0, si).reduce((sum, s) => sum + (s.values[i] ?? 0), 0);
      const [a, b] = [y(below), y(below + (v ?? 0))];
      const last = d.series.slice(si + 1).every((s) => !s.values[i]);
      const gap = below > 0 ? 2 : 0;
      return { x: at(i) - w / 2, y: b, w, h: Math.max(0, a - b - gap), r: last ? [4, 4, 0, 0] : [0, 0, 0, 0] };
    }
    const x = at(i) - (k * (w + 2) - 2) / 2 + si * (w + 2);
    const [a, b] = [y(zero), y(v ?? zero)];
    return { x, y: Math.min(a, b), w, h: Math.abs(a - b), r: b <= a ? [4, 4, 0, 0] : [0, 0, 4, 4] };
  };

  /** A line breaks where a value is missing instead of guessing across the gap. */
  const runs = (values: readonly (number | null)[]) => {
    const out: (readonly [number, number])[][] = [[]];
    values.forEach((v, i) => { if (v === null) out.push([]); else out[out.length - 1]!.push([at(i), y(v)]); });
    return out.filter((r) => r.length > 1);
  };

  const every = Math.max(1, Math.ceil((Math.min(120, Math.max(...d.labels.map(textWidth))) + 12) / slot));
  const caps = kind === 'bar' && k === 1 && all.every((v) => textWidth(d.format(v)) + 4 <= slot);
  const move = (to: number) => setHover(Math.max(0, Math.min(n - 1, to)));
  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (step) { e.preventDefault(); move(hover === null ? (step > 0 ? 0 : n - 1) : hover + step); }
    if (e.key === 'Escape') setHover(null);
  };
  const go = still ? { duration: 0 } : { duration: 0.55, ease: EASE };
  const columns = inColumns(theme);

  return (
    <div className="cw-plane" ref={box}>
      <svg
        width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0} data-tone="c1"
        aria-label={`${label}. ${n} ${n === 1 ? 'point' : 'points'}. Use the arrow keys to read values.`}
        onKeyDown={onKeyDown} onBlur={() => setHover(null)} onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          move(Math.floor(flat ? (e.clientY - r.top - pad.t) / lane : (e.clientX - r.left - pad.l) / slot));
        }}
      >
        {flat ? null : ticks.map((t) => (
          <g key={t} className="cw-tick">
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} data-zero={t === 0 || undefined} />
            <text x={pad.l - 9} y={y(t)} dy=".34em" textAnchor="end">{d.format(t)}</text>
          </g>
        ))}
        {hover === null ? null : flat
          ? <rect className="cw-band" x={0} y={pad.t + lane * hover} width={W} height={lane} rx={6} />
          : curve
            ? <line className="cw-guide" x1={at(hover)} x2={at(hover)} y1={pad.t} y2={pad.t + plotH} />
            : <rect className="cw-band" x={at(hover) - slot / 2} y={pad.t} width={slot} height={plotH} />}

        {signature ? (
          <motion.g key={`area-${theme}`} className="ck-area" data-tone="c1" initial={still ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={go}>
            <g transform={`translate(${columns ? pad.l : at(0)} ${pad.t})`}>
              <Plot theme={theme} W={columns ? plotW : slot * (n - 1)} H={plotH} pts={d.series[0]!.values.map((v, i) => [columns ? slot * (i + 0.5) : slot * i, y(v!) - pad.t] as const)} />
            </g>
          </motion.g>
        ) : curve ? d.series.map((s, si) => runs(s.values).map((run, ri) => {
          const line = trendLine(theme, run);
          return (
            <g key={`${si}-${ri}`} className={`cw-curve s-${k === 1 ? 'solo' : si}`}>
              {kind === 'area' ? <motion.path className="cw-wash" d={`${line} L${run[run.length - 1]![0]},${y(zero)} L${run[0]![0]},${y(zero)} Z`} initial={still ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={go} /> : null}
              <motion.path className="cw-line" d={line} initial={still ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={still ? go : { duration: 0.9, ease: EASE }} />
            </g>
          );
        })) : null}

        {d.series.map((s, si) => s.values.slice(0, n).map((_, i) => {
          const b = mark(si, i);
          return (
            <motion.path
              key={`${si}-${i}`}
              className={`cw-mark s-${k === 1 ? 'solo' : si} ${curve ? 'is-dot' : ''} ${hover !== null && hover !== i ? 'is-off' : ''}`}
              initial={still ? false : { d: shape(flat ? { ...b, w: 0 } : { ...b, y: y(zero), h: 0 }) }}
              animate={{ d: shape(b) }}
              transition={still ? go : { ...go, delay: Math.min(0.3, i * 0.018) }}
            />
          );
        }))}

        {goal && !flat ? (
          <g className="cw-goal">
            <line x1={pad.l} x2={W - pad.r} y1={y(goal.value)} y2={y(goal.value)} />
            <text x={W - pad.r} y={y(goal.value) - 6} textAnchor="end">{goal.label} {d.format(goal.value)}</text>
          </g>
        ) : null}
        {caps ? d.series[0]!.values.map((v, i) => (v === null ? null : <text key={i} className="cw-cap" x={at(i)} y={v < 0 ? y(v) + 14 : y(v) - 7} textAnchor="middle">{d.format(v)}</text>)) : null}
        {flat
          ? d.labels.map((l, i) => (
              <g key={i}>
                <text className="cw-name" x={0} y={pad.t + lane * (i + 0.5)} dy=".34em">{clip(l, pad.l - 10)}<title>{l}</title></text>
                {k === 1 && d.series[0]!.values[i] != null ? <text className="cw-cap" x={Math.max(xv(zero), xv(d.series[0]!.values[i]!)) + 8} y={pad.t + lane * (i + 0.5)} dy=".34em">{d.format(d.series[0]!.values[i]!)}</text> : null}
              </g>
            ))
          : d.labels.map((l, i) => (i % every === 0 ? <text key={i} className="cw-name" data-on={hover === i || undefined} x={at(i)} y={H - 6} textAnchor="middle">{clip(l, Math.max(slot * every - 6, 24))}</text> : null))}
      </svg>
      {hover === null ? null : (
        <div className="cw-tip" role="status" style={flat ? { left: pad.l + 12, top: pad.t + lane * hover } : { left: at(hover), top: 6 }} data-edge={flat || hover < n * 0.3 ? 'start' : hover >= n * 0.7 ? 'end' : undefined} data-below={flat || undefined}>
          <small>{d.labels[hover]}</small>
          {d.series.map((s, si) => (
            <span key={si}><i className={`s-${k === 1 ? 'solo' : si}`} /><b>{s.values[hover] == null ? '—' : d.format(s.values[hover]!)}</b>{k > 1 ? <em>{s.name}</em> : null}</span>
          ))}
          {kind === 'stacked' ? <span className="is-total"><i /><b>{d.format(totals[hover]!)}</b><em>Total</em></span> : null}
        </div>
      )}
    </div>
  );
}

function HeatMap({ d }: { readonly d: ChartData }) {
  const max = Math.max(...d.series.flatMap((s) => s.values.map((v) => Math.abs(v ?? 0))), 1e-9);
  const roomy = d.labels.length <= 9;
  return (
    <div className="cw-heat" style={{ gridTemplateColumns: `max-content repeat(${d.labels.length}, minmax(${roomy ? 34 : 12}px, 1fr))` }}>
      <span />
      {d.labels.map((l, i) => <small key={i}>{roomy || i % Math.ceil(d.labels.length / 8) === 0 ? l : ''}</small>)}
      {d.series.map((s, si) => [
        <b key={`n${si}`}>{s.name}</b>,
        ...d.labels.map((l, i) => {
          const v = s.values[i] ?? null;
          const text = v === null ? '—' : d.format(v);
          return <i key={`${si}-${i}`} title={`${s.name}, ${l}: ${text}`} style={{ '--heat': `${v === null ? 0 : Math.round(8 + (Math.abs(v) / max) * 52)}%`, animationDelay: `${(si + i) * 14}ms` } as CSSProperties}>{roomy ? text : ''}</i>;
        }),
      ])}
    </div>
  );
}

function Share({ d }: { readonly d: ChartData }) {
  const parts = d.labels.map((label, i) => ({ key: `${i}`, label, v: Math.max(0, d.series[0]!.values[i] ?? 0) })).sort((a, b) => b.v - a.v);
  const shown = parts.length > 5 ? parts.slice(0, 4) : parts;
  const rest = parts.slice(shown.length).reduce((sum, p) => sum + p.v, 0);
  const slices = [...shown.map((p, i) => ({ ...p, tone: `c${i + 1}` as Tone })), ...(rest ? [{ key: 'rest', label: `${parts.length - shown.length} others`, v: rest, tone: 'muted' as Tone }] : [])];
  return <Donut size={148} slices={slices} center={d.format(parts.reduce((sum, p) => sum + p.v, 0))} sub="total" />;
}

/** One reading against its limit, on the theme's own instrument. */
export function Dial({ value, max, text, note }: { readonly value: number; readonly max: number; readonly text: string; readonly note?: string }) {
  const { theme } = usePrefs();
  return (
    <div className="mc-dial cw-dial" role="img" aria-label={`${text}${note ? `, ${note}` : ''}`}>
      <Gauge theme={theme} short={max > 0 ? (value / max) * 100 : 0} long={null} high={101} />
      <span className="mc-dial__read"><strong>{text}</strong>{note ? <span>{note}</span> : null}</span>
    </div>
  );
}

/* ---------------- table ---------------- */

const STATE: readonly (readonly ['ok' | 'warn' | 'bad' | 'muted', RegExp])[] = [
  ['ok', /^(?:✅|✓)?\s*(?:pass(?:ed|ing)?|done|ok|ready|live|shipped|success|succeeded|completed?|fixed|healthy|merged|✅|✓)$/i],
  ['bad', /^(?:❌|✗)?\s*(?:fail(?:ed|ing|s)?|error|broken|blocked|down|critical|❌|✗)$/i],
  ['warn', /^(?:⚠️?)?\s*(?:warn(?:ing)?|pending|partial|in progress|running|flaky|slow|at risk|⚠️?)$/i],
  ['muted', /^(?:todo|to do|skipped|not started|draft|queued|off|planned)$/i],
];
const stateOf = (cell: string) => STATE.find(([, re]) => re.test(cell.trim()))?.[0];
const FOLD = 12;

function Grid({ t, inline }: { readonly t: TableData; readonly inline: (s: string) => ReactNode }) {
  const still = (useReducedMotion() ?? false) || usePrefs().reduceMotion;
  const [sort, setSort] = useState<{ readonly ci: number; readonly down: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const cols = useMemo(() => t.columns.map((_, ci) => {
    const figures = columnFigures(t.rows, ci);
    const filled = t.rows.map((r) => r[ci] ?? '').filter((c) => !isBlank(c));
    return { figures, state: !figures && filled.length > 0 && filled.every(stateOf) };
  }), [t]);
  const order = useMemo(() => {
    const ids = t.rows.map((_, i) => i);
    if (!sort) return ids;
    const values = cols[sort.ci]?.figures?.values;
    const blank = (i: number) => isBlank(t.rows[i]![sort.ci] ?? '');
    return ids.sort((a, b) => {
      if (blank(a) !== blank(b)) return blank(a) ? 1 : -1; // empty cells stay last either way
      const by = values ? (values[a] ?? 0) - (values[b] ?? 0) : (t.rows[a]![sort.ci] ?? '').localeCompare(t.rows[b]![sort.ci] ?? '', undefined, { numeric: true });
      return (sort.down ? -by : by) || a - b;
    });
  }, [t, cols, sort]);
  // One column carries bars: the one sorted by, else the first with figures.
  const measured = sort && cols[sort.ci]?.figures ? sort.ci : cols.findIndex((c) => c.figures);
  const bars = cols[measured]?.figures?.values;
  const max = bars && t.rows.length > 2 && bars.every((v) => (v ?? 0) >= 0) ? Math.max(...bars.map((v) => v ?? 0)) : 0;
  const shown = open ? order : order.slice(0, FOLD);
  return (
    <>
      <div className="cw-table-wrap" tabIndex={0} role="group" aria-label="Table">
        <table className="cw-table">
          <thead>
            <tr>
              {t.columns.map((c, ci) => {
                const on = sort?.ci === ci;
                const Arrow = on && !sort.down ? ChevronUp : ChevronDown;
                return (
                  <th key={ci} className={cols[ci]!.figures ? 'is-num' : undefined} aria-sort={on ? (sort.down ? 'descending' : 'ascending') : undefined}>
                    {t.rows.length > 1 ? (
                      <button type="button" data-on={on || undefined} onClick={() => setSort(!on ? { ci, down: Boolean(cols[ci]!.figures) } : sort.down === Boolean(cols[ci]!.figures) ? { ci, down: !sort.down } : null)}>
                        <span>{c ? inline(c) : 'Name'}</span><Arrow size={12} aria-hidden="true" />
                      </button>
                    ) : inline(c)}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {/* Rows glide when sorted. Measuring them at any other time would stop the page for every word of a reply. */}
            {shown.map((ri) => (
              <motion.tr key={ri} layout={still || t.rows.length > 60 ? false : 'position'} layoutDependency={sort} transition={{ duration: 0.32, ease: EASE }}>
                {t.columns.map((_, ci) => {
                  const cell = t.rows[ri]![ci] ?? '';
                  const state = cols[ci]!.state ? stateOf(cell) : undefined;
                  const share = ci === measured && max > 0 ? (bars![ri] ?? 0) / max : null;
                  return (
                    <td key={ci} className={cols[ci]!.figures ? 'is-num' : undefined}>
                      {state ? <Pill tone={state}>{cell.replace(/^(?:✅|✓|❌|✗|⚠️?)\s*(?=\S)/, '')}</Pill> : inline(cell)}
                      {share === null ? null : <i className="cw-cellbar" style={{ width: `${share * 100}%` }} aria-hidden="true" />}
                    </td>
                  );
                })}
              </motion.tr>
            ))}
          </tbody>
        </table>
      </div>
      {t.rows.length > FOLD ? (
        <button type="button" className="cw-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show fewer' : `Show all ${t.rows.length} rows`}</button>
      ) : null}
    </>
  );
}

/* ---------------- one dataset, several views ---------------- */

export function DataView({ title, caption, table, chart, kind, inline = (s) => s, live = false }: {
  readonly title?: string;
  readonly caption?: string;
  /** Given for a table; charts derive theirs. */
  readonly table?: TableData;
  /** Given for a chart; tables derive theirs when their figures compare. */
  readonly chart?: ChartData;
  /** The chart to open with; a table opens as a table. */
  readonly kind?: ChartKind;
  readonly inline?: (s: string) => ReactNode;
  /** Rows are still arriving. */
  readonly live?: boolean;
}) {
  const d = useMemo(() => chart ?? (table && !live ? tableToChart(table) : null), [chart, table, live]);
  const t = useMemo(() => table ?? chartToTable(chart!), [chart, table]);
  // Short names read as columns; long names need the room a ranking gives them.
  const best: ChartKind = kind ?? (d && d.labels.every((l) => l.length <= 9) ? 'bar' : 'hbar');
  const views = d ? viewsFor(d, best) : [];
  const [picked, setView] = useState<View | null>(null);
  const view: View = picked && views.includes(picked) ? picked : kind && d ? kind : 'table';
  const name = title || (view === 'table' ? 'Table' : 'Chart');
  return (
    <>
      <div className="cw-head">
        {title ? <span className="cw-title">{title}</span> : <span className="cw-kind">{live ? 'Filling in…' : `${t.rows.length} ${t.rows.length === 1 ? 'row' : 'rows'}`}</span>}
        {caption ? <span className="cw-caption">{caption}</span> : null}
        <span className="cw-tools">
          {views.length > 1 ? (
            <span className="cw-views" role="group" aria-label="Show as">
              {views.map((v) => {
                const [label, Glyph] = VIEW[v];
                return <button key={v} type="button" aria-label={label} title={label} aria-pressed={v === view} onClick={() => setView(v)}><Glyph size={14} strokeWidth={1.75} aria-hidden="true" /></button>;
              })}
            </span>
          ) : null}
          {live ? null : <CopyButton className="cw-icon-btn" label="Copy as a table" text={() => toTsv(t)} />}
        </span>
      </div>
      {d && d.series.length > 1 && view !== 'table' && view !== 'heatmap' ? (
        <div className="cw-legend">{d.series.map((s, i) => <span key={i}><i className={`s-${i}`} />{s.name || `Series ${i + 1}`}</span>)}</div>
      ) : null}
      {!d || view === 'table' ? <Grid t={t} inline={inline} />
        : view === 'donut' ? <Share d={d} />
        : view === 'heatmap' ? <HeatMap d={d} />
        : <Plane d={d} kind={view} label={name} />}
    </>
  );
}
