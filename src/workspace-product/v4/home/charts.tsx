/**
 * Studio Home's chart kit: hand-drawn SVG, no chart library. Every widget's figures, charts and tables come from here so
 * they read as one system: KPI tiles with a delta and a trend, a gradient area with a hover readout, bars, a donut, a
 * progress ring, and inline bars for table cells. Each theme draws the area its own way (chart-looks.tsx). Colors are the --c-* series tokens in home.css, so every theme
 * repaints them; motion is one arrival (wipe, sweep, grow) that reduced motion skips.
 */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { usePrefs } from '../desktop';
import { inColumns, Plot, trendLine } from './chart-looks';

export type Tone = 'c1' | 'c2' | 'c3' | 'c4' | 'c5' | 'up' | 'down' | 'warn' | 'muted';

export const compact = (n: number): string =>
  Math.abs(n) >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e4 ? `${Math.round(n / 1e3)}k` : Math.abs(n) >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${Math.round(n * 100) / 100}`;

/* ---------------- KPI tile ---------------- */

export function Kpi({ label, value, delta, tone, trend, sub }: {
  label: string;
  value: ReactNode;
  /** Percent change, signed. */
  delta?: number | null;
  tone?: Tone;
  trend?: readonly number[];
  sub?: ReactNode;
}) {
  return (
    <div className="ck-kpi" data-tone={tone}>
      <span className="ck-kpi__label">{label}</span>
      <strong className="ck-kpi__value">{value}</strong>
      {delta != null && Number.isFinite(delta) ? (
        <span className="ck-delta" data-dir={delta >= 0 ? 'up' : 'down'}>{delta >= 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(Math.abs(delta) >= 10 ? 0 : 1)}%</span>
      ) : sub ? <span className="ck-kpi__sub">{sub}</span> : null}
      {trend && trend.length > 1 ? <Spark values={trend} tone={tone ?? 'c1'} /> : null}
    </div>
  );
}

/* ---------------- Sparkline ---------------- */

export function Spark({ values, tone = 'c1', fill = true }: { values: readonly number[]; tone?: Tone; fill?: boolean }) {
  const id = useId().replace(/:/g, '');
  const { theme } = usePrefs();
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * 100, 28 - ((v - min) / span) * 24] as const);
  const line = trendLine(theme, pts);
  return (
    <svg className="ck-spark" data-tone={tone} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.35" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {fill ? <path d={`${line} L100,30 L0,30 Z`} fill={`url(#${id})`} /> : null}
      <path d={line} className="ck-spark__line" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/* ---------------- Area chart with hover readout ---------------- */

export interface Pt { readonly t: string; readonly v: number }

export function Area({ points, tone = 'c1', format = compact, label, height = 120 }: {
  points: readonly Pt[];
  tone?: Tone;
  format?: (n: number) => string;
  label: string;
  height?: number;
}) {
  const id = useId().replace(/:/g, '');
  const { theme } = usePrefs();
  const [hover, setHover] = useState<number | null>(null);
  // Drawn at its real size, so round and slanted marks keep their shape.
  const box = useRef<SVGSVGElement>(null);
  const [[W, H], setSize] = useState<readonly [number, number]>([400, 100]);
  const drawn = points.length >= 2;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const measure = () => { if (el.clientWidth && el.clientHeight) setSize([el.clientWidth, el.clientHeight]); };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [drawn]);
  if (!drawn) return <div className="ck-empty" style={{ height }}>Not enough data to chart yet</div>;
  const vals = points.map((p) => p.v);
  const lo = Math.min(0, ...vals);
  const hi = Math.max(...vals);
  const max = hi === lo ? lo + 1 : hi + (hi - lo) * 0.12;
  const columns = inColumns(theme);
  const x = (i: number) => (columns ? (i + 0.5) / points.length : i / (points.length - 1)) * W;
  const y = (v: number) => H - ((v - lo) / (max - lo)) * H;
  const cur = hover === null ? null : points[hover]!;
  return (
    <figure className="ck-area" data-tone={tone} data-columns={columns ? '' : undefined} style={{ height }} aria-label={label}>
      <svg
        ref={box}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={label}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - r.left) / r.width) * (columns ? points.length : points.length - 1) - (columns ? 0.5 : 0)))));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <clipPath id={`${id}-c`}><rect className="ck-wipe" x="-8" y="-8" width={W + 16} height={H + 8} /></clipPath>
        </defs>
        {[0.25, 0.5, 0.75].map((t) => <line key={t} className="ck-grid" x1="0" x2={W} y1={H * t} y2={H * t} vectorEffect="non-scaling-stroke" />)}
        <g clipPath={`url(#${id}-c)`}>
          <Plot theme={theme} pts={points.map((p, i) => [x(i), y(p.v)] as const)} W={W} H={H} />
        </g>
        {hover !== null ? <line className="ck-guide" x1={x(hover)} x2={x(hover)} y1="0" y2={H} vectorEffect="non-scaling-stroke" /> : null}
      </svg>
      {cur && hover !== null ? (
        <>
          <span className="ck-dot" style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(cur.v) / H) * 100}%` }} />
          <span className="ck-tip" style={{ left: `${(x(hover) / W) * 100}%` }} data-edge={hover > points.length * 0.7 ? 'end' : hover < points.length * 0.3 ? 'start' : undefined}>
            <b>{format(cur.v)}</b>
            <small>{cur.t}</small>
          </span>
        </>
      ) : null}
      <figcaption className="ck-axis"><span>{points[0]!.t}</span><span>{points[points.length - 1]!.t}</span></figcaption>
    </figure>
  );
}

/* ---------------- Bars ---------------- */

export function Bars({ data, tone = 'c1', format = compact, height = 96, label, highlightLast }: {
  data: readonly { readonly label: string; readonly v: number; readonly tone?: Tone }[];
  tone?: Tone;
  format?: (n: number) => string;
  height?: number;
  label: string;
  highlightLast?: boolean;
}) {
  const max = Math.max(1, ...data.map((d) => d.v));
  const every = Math.max(1, Math.ceil(data.length / 7));
  return (
    <figure className="ck-bars" style={{ height }} role="img" aria-label={label}>
      <div className="ck-bars__plot">
        {data.map((d, i) => (
          <span key={`${d.label}${i}`} className="ck-bars__col" data-tone={d.tone ?? tone} data-last={highlightLast && i === data.length - 1 ? '' : undefined} title={`${d.label}: ${format(d.v)}`}>
            <i style={{ height: `${Math.max(d.v ? 4 : 1.5, (d.v / max) * 100)}%`, animationDelay: `${i * 18}ms` }} />
          </span>
        ))}
      </div>
      <figcaption className="ck-bars__labels" aria-hidden="true">
        {data.map((d, i) => <span key={`${d.label}${i}`}>{i % every === 0 || i === data.length - 1 ? d.label : ''}</span>)}
      </figcaption>
    </figure>
  );
}

/* ---------------- Donut with legend ---------------- */

export interface Slice { readonly key: string; readonly label: string; readonly v: number; readonly tone: Tone }

export function Donut({ slices, center, sub, size = 104 }: { slices: readonly Slice[]; center: ReactNode; sub?: string; size?: number }) {
  const total = slices.reduce((n, s) => n + s.v, 0);
  const R = 15.9155;
  const live = slices.filter((s) => s.v > 0);
  const gap = live.length > 1 ? 1.4 : 0;
  let at = 0;
  return (
    <div className="ck-donut">
      <div className="ck-donut__ring" style={{ width: size, height: size }}>
        <svg viewBox="0 0 42 42" aria-hidden="true">
          <circle cx="21" cy="21" r={R} className="ck-donut__track" />
          {total > 0 ? slices.map((s, i) => {
            const len = (s.v / total) * 100;
            const seg = s.v > 0 ? (
              <circle key={s.key} cx="21" cy="21" r={R} className="ck-donut__seg" data-tone={s.tone}
                strokeDasharray={`${Math.max(0.01, len - gap)} ${100 - Math.max(0.01, len - gap)}`} strokeDashoffset={25 - at}
                style={{ animationDelay: `${i * 90}ms` }} />
            ) : null;
            at += len;
            return seg;
          }) : null}
        </svg>
        <span className="ck-donut__center"><strong>{center}</strong>{sub ? <small>{sub}</small> : null}</span>
      </div>
      <ul className="ck-legend">
        {slices.map((s) => (
          <li key={s.key} data-tone={s.tone}>
            <i />
            <span>{s.label}</span>
            <b>{s.v.toLocaleString()}</b>
            <small>{total ? `${Math.round((s.v / total) * 100)}%` : '—'}</small>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------- Progress ring ---------------- */

export function Ring({ ratio, tone = 'c1', size = 96, stroke = 3.2, children }: { ratio: number; tone?: Tone; size?: number; stroke?: number; children?: ReactNode }) {
  const r = Math.max(0, Math.min(1, ratio));
  return (
    <div className="ck-ring" data-tone={tone} style={{ width: size, height: size }}>
      <svg viewBox="0 0 42 42" aria-hidden="true">
        <circle cx="21" cy="21" r="15.9155" className="ck-ring__track" strokeWidth={stroke} />
        <circle cx="21" cy="21" r="15.9155" className="ck-ring__fill" strokeWidth={stroke} strokeDasharray={`${r * 100} ${100 - r * 100}`} strokeDashoffset="25" />
      </svg>
      <span className="ck-ring__center">{children}</span>
    </div>
  );
}

/* ---------------- Inline bar for table cells ---------------- */

export function CellBar({ v, max, tone = 'c1', children }: { v: number; max: number; tone?: Tone; children?: ReactNode }) {
  return (
    <span className="ck-cellbar" data-tone={tone}>
      <i style={{ width: `${max > 0 ? Math.max(2, (v / max) * 100) : 0}%` }} />
      <b>{children ?? compact(v)}</b>
    </span>
  );
}

/** A status pill: ok / warn / bad / info. */
export function Pill({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted'; children: ReactNode }) {
  return <span className="ck-pill" data-pill={tone}>{children}</span>;
}

/** Day buckets for the last `days` days, counting timestamps into them (local time). */
export function perDay(stamps: readonly (string | number | null | undefined)[], days = 14): { label: string; v: number }[] {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const out = Array.from({ length: days }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() - (days - 1 - i));
    return { t: d.getTime(), label: d.toLocaleDateString([], { day: 'numeric', month: 'short' }), v: 0 };
  });
  for (const s of stamps) {
    if (s == null) continue;
    const t = typeof s === 'number' ? s : Date.parse(s);
    if (!Number.isFinite(t)) continue;
    const i = Math.floor((t - out[0]!.t) / 86_400_000);
    if (i >= 0 && i < days) out[i]!.v++;
  }
  return out.map(({ label, v }) => ({ label, v }));
}
