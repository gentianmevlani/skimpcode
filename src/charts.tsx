// Inline-SVG charts (the CSP allows no chart CDN). Every chart takes real engine numbers and renders an
// empty state rather than a placeholder shape when there is nothing to show. Colour: orange carries the
// primary series, white the secondary, grey the rest; values and labels are always printed too.
import type { ReactNode } from 'react';
import { bytes } from './ui';

export interface Slice { readonly label: string; readonly value: number }
const SERIES = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)'];
export const seriesColor = (i: number) => SERIES[i % SERIES.length];

export function ChartCard({ title, sub, children, aside }: { title: string; sub?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="plate chart-card">
      <div className="plate__head"><h2>{title}</h2>{aside}</div>
      {sub ? <p className="plate__sub">{sub}</p> : null}
      {children}
    </section>
  );
}

const NoData = ({ children }: { children?: ReactNode }) => <div className="chart-empty">{children ?? 'No observations yet'}</div>;

/** Ring chart with a centred headline and a legend that lists every value. */
export function Donut({ data, center, caption, format = String, size = 132 }: {
  data: readonly Slice[]; center?: ReactNode; caption?: ReactNode; format?: (n: number) => string; size?: number;
}) {
  const total = data.reduce((s, d) => s + Math.max(0, d.value), 0);
  if (!total) return <NoData />;
  const r = 52, c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="donut">
      <svg viewBox="0 0 132 132" width={size} height={size} role="img"
        aria-label={data.map(d => `${d.label} ${format(d.value)}`).join(', ')}>
        <circle cx="66" cy="66" r={r} className="donut__track" />
        {data.map((d, i) => {
          const len = (Math.max(0, d.value) / total) * c;
          const gap = data.filter(x => x.value > 0).length > 1 ? Math.min(2.5, len / 3) : 0;
          const el = <circle key={d.label} cx="66" cy="66" r={r} fill="none" stroke={seriesColor(i)} strokeWidth="14"
            strokeDasharray={`${Math.max(0, len - gap)} ${c}`} strokeDashoffset={-offset} transform="rotate(-90 66 66)"
            className="donut__arc" />;
          offset += len;
          return el;
        })}
        {center ? <foreignObject x="26" y="40" width="80" height="52"><div className="donut__center">{center}</div></foreignObject> : null}
      </svg>
      <ul className="legend">
        {data.map((d, i) => <li key={d.label}><span className="legend__swatch" style={{ background: seriesColor(i) }} />
          <span className="legend__label">{d.label}</span><span className="legend__value">{format(d.value)}</span></li>)}
        {caption ? <li className="legend__caption">{caption}</li> : null}
      </ul>
    </div>
  );
}

/** Horizontal ranked bars; the label and value are text, the bar is the comparison. */
export function HBars({ data, format = String, max: limit = 8 }: { data: readonly Slice[]; format?: (n: number) => string; max?: number }) {
  const rows = [...data].filter(d => d.value > 0).sort((a, b) => b.value - a.value).slice(0, limit);
  if (!rows.length) return <NoData />;
  const top = rows[0]?.value ?? 1;
  return (
    <div className="hbars" role="list">
      {rows.map((d, i) => (
        <div className="hbars__row" role="listitem" key={d.label}>
          <span className="hbars__label" title={d.label}>{d.label}</span>
          <span className="hbars__track"><span className="hbars__fill" style={{ width: `${(d.value / top) * 100}%`, background: i === 0 ? 'var(--chart-1)' : 'var(--chart-2)' }} /></span>
          <span className="hbars__value">{format(d.value)}</span>
        </div>
      ))}
    </div>
  );
}

/** Vertical columns over ordered buckets (days, scans). Peak bucket is orange. */
export function Columns({ data, format = String, height = 120 }: { data: readonly Slice[]; format?: (n: number) => string; height?: number }) {
  if (!data.some(d => d.value > 0)) return <NoData />;
  const top = Math.max(...data.map(d => d.value));
  const w = 100 / data.length;
  return (
    <div className="columns">
      <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" width="100%" height={height} role="img"
        aria-label={data.map(d => `${d.label} ${format(d.value)}`).join(', ')}>
        {[0.25, 0.5, 0.75].map(g => <line key={g} x1="0" x2="100" y1={height * g} y2={height * g} className="columns__grid" />)}
        {data.map((d, i) => {
          const h = top ? (d.value / top) * (height - 4) : 0;
          return <rect key={d.label + i} x={i * w + w * 0.18} width={w * 0.64} y={height - h} height={h} rx="0.8"
            fill={d.value === top ? 'var(--chart-1)' : 'var(--chart-3)'}><title>{`${d.label}: ${format(d.value)}`}</title></rect>;
        })}
      </svg>
      <div className="columns__axis">{data.map((d, i) => <span key={d.label + i}>{d.label}</span>)}</div>
    </div>
  );
}

/** One proportion against its whole, e.g. used vs total disk. */
export function Meter({ value, total, label, format = bytes }: { value: number; total: number; label: string; format?: (n: number) => string }) {
  if (!total) return <NoData />;
  const pct = Math.min(1, Math.max(0, value / total));
  return (
    <div className="meter">
      <div className="meter__head"><span>{label}</span><strong>{Math.round(pct * 100)}%</strong></div>
      <div className="meter__track" role="meter" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <span style={{ width: `${pct * 100}%` }} />
      </div>
      <div className="meter__foot"><span>{format(value)}</span><span>of {format(total)}</span></div>
    </div>
  );
}

/** Big number tile with an optional inline sparkline from real ordered values. */
export function Kpi({ value, label, spark, hint }: { value: ReactNode; label: string; spark?: readonly number[]; hint?: ReactNode }) {
  const pts = spark && spark.length > 1 ? spark : null;
  const top = pts ? Math.max(1, ...pts) : 1;
  return (
    <div className="plate kpi">
      <div className="kpi__value">{value}</div>
      <div className="kpi__label">{label}</div>
      {hint ? <div className="kpi__hint">{hint}</div> : null}
      {pts ? <svg className="kpi__spark" viewBox={`0 0 ${pts.length - 1} 20`} preserveAspectRatio="none" aria-hidden="true">
        <polyline points={pts.map((v, i) => `${i},${20 - (v / top) * 18 - 1}`).join(' ')} />
      </svg> : null}
    </div>
  );
}

/** Count events into the last `days` calendar days, oldest first. */
export function perDay(dates: readonly (string | null | undefined)[], days = 14): Slice[] {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const buckets = Array.from({ length: days }, (_, i) => {
    const d = new Date(start); d.setDate(start.getDate() - (days - 1 - i));
    return { day: d, value: 0 };
  });
  for (const iso of dates) {
    if (!iso) continue;
    const t = new Date(iso); t.setHours(0, 0, 0, 0);
    const b = buckets.find(x => x.day.getTime() === t.getTime());
    if (b) b.value++;
  }
  return buckets.map((b, i) => ({ label: i % 2 === (days - 1) % 2 ? `${b.day.getMonth() + 1}/${b.day.getDate()}` : '', value: b.value }));
}

/** Tally items by a key, preserving first-seen order. */
export function tally<T>(items: readonly T[], key: (t: T) => string): Slice[] {
  const m = new Map<string, number>();
  for (const it of items) m.set(key(it), (m.get(key(it)) ?? 0) + 1);
  return [...m].map(([label, value]) => ({ label, value }));
}
