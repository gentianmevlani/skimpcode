/*
 * Observatory: execution telemetry drawn from the workspace's own tasks and ledger — no sample data.
 * Route and outcome are independent. Selecting a capability does not prove successful reuse.
 */
import { useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { ASSURANCE_CLASS_LABELS, parseEditHistory, type EconomicsSummary, type ModelTierId, type NativeEditHistory, type TimelineEvent, type WorkspaceTaskCard } from '../workspaceClient';
import type { V4Ctx } from './model';
import { Horizon } from './horizon';
import { CodeAtlas3D } from './embeds';
import { groupTurns, NativeEdits } from './native-edit-history';
import { plural } from '../../../shared/vibecheck';
import { Btn, Icon, Metric, PageHead, PanelHead, Tag, clock, downloadText, pct, short } from './ui';

const RANGES = { '7d': 7, '30d': 30, '90d': 90 } as const;
type Range = keyof typeof RANGES;
const DAY = 86_400_000;

type RouteId = ModelTierId | 'none';
const ROUTES: readonly { readonly id: RouteId; readonly label: string; readonly color: string }[] = [
  { id: 'zero_token_wasm', label: 'Capability route', color: '#3aa877' },
  { id: 'fast_islx', label: 'Fast SkimpCode model', color: '#9b86f0' },
  { id: 'frontier', label: 'Frontier model', color: '#c98a2e' },
  { id: 'none', label: 'Unrouted', color: '#6b6b6b' },
];
const routeOf = (t: WorkspaceTaskCard): RouteId => ROUTES.find(r => r.id === t.routeTier)?.id ?? 'none';

type OutcomeId = 'verified' | 'done' | 'resynth' | 'held' | 'abstain' | 'failed' | 'blocked' | 'unverified';
const OUTCOMES: readonly { readonly id: OutcomeId; readonly label: string; readonly icon: string }[] = [
  { id: 'verified', label: 'Verified receipt', icon: 'checkcircle' },
  { id: 'done', label: 'Completed', icon: 'check' },
  { id: 'resynth', label: 'Re-synthesized', icon: 'refresh' },
  { id: 'held', label: 'Held for approval', icon: 'lock' },
  { id: 'abstain', label: 'Abstained', icon: 'warning' },
  { id: 'failed', label: 'Failed', icon: 'warning' },
  { id: 'blocked', label: 'Blocked', icon: 'lock' },
  { id: 'unverified', label: 'Unverified', icon: 'warning' },
];
const outcomeOf = (t: WorkspaceTaskCard): OutcomeId => {
  if (t.status === 'UNVERIFIED') return 'unverified';
  if (/FAILED|ERROR|INTEGRITY_VIOLATION/.test(t.status)) return 'failed';
  if (/BLOCKED|DENIED/.test(t.status) || t.blockedPaths?.length) return 'blocked';
  if (t.approvalId || ['APPROVAL_REQUIRED', 'AWAITING_APPROVAL'].includes(t.status)) return 'held';
  if (t.decision === 'ABSTAIN' || t.status === 'ABSTAINED') return 'abstain';
  if (t.decision === 'INVALIDATED_RESYNTHESIZE') return 'resynth';
  if (!['EXECUTED', 'EXECUTED_WITH_PROVIDER_FALLBACK', 'COMPLETED'].includes(t.status)) return 'unverified';
  return t.receiptVerified && t.receiptId ? 'verified' : 'done';
};

const isModelFreeReuse = (t: WorkspaceTaskCard): boolean =>
  t.verifiedReuse === true && t.routeTier === 'zero_token_wasm' && t.tokensUsed === 0 &&
  !!t.capabilityId && !!t.assuranceClass && t.assuranceClass !== 'UNVERIFIED' && outcomeOf(t) === 'verified';

// Build the download from counts and validated dimensions only. Raw tasks
// contain prompts and nested receipts. Neither belongs in a metrics export.
function exportMetrics(range: Range, tasks: readonly WorkspaceTaskCard[], econ: EconomicsSummary, history?: NativeEditHistory) {
  const groups = new Map<string, { route: RouteId; outcome: OutcomeId; turns: number; modelFreeReuse: number }>();
  for (const task of tasks) {
    const route = routeOf(task);
    const outcome = outcomeOf(task);
    const key = route + '>' + outcome;
    const group = groups.get(key) ?? { route, outcome, turns: 0, modelFreeReuse: 0 };
    group.turns++;
    if (isModelFreeReuse(task)) group.modelFreeReuse++;
    groups.set(key, group);
  }
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0 ? n : null;
  const usd = (n: number | null) => n !== null && Number.isFinite(n) && n >= 0 ? n : null;
  const edits = parseEditHistory(history);
  const metrics = {
    schema: 'skimpcode.run-metrics/v1',
    range,
    tasksByRoute: [...groups.values()],
    nativeEdits: edits && { status: edits.status, limited: edits.limited, groups: groupTurns(edits.runs) },
    // Session totals cover the current host lifetime independently of the date filter.
    sessionEconomics: {
      totalRuns: count(econ.totalRuns),
      totalTokensUsed: count(econ.totalTokensUsed),
      zeroTokenHits: count(econ.zeroTokenHits),
      verifiedReceiptsCount: count(econ.verifiedReceiptsCount),
      unpricedRuns: count(econ.unpricedRuns),
      reportedInferenceUsd: usd(econ.reportedInferenceUsd),
      totalInferenceUsd: econ.unpricedRuns === 0 ? usd(econ.totalInferenceUsd) : null,
    },
  };
  downloadText(`skimpcode-run-metrics-${range}.json`, JSON.stringify(metrics, null, 2));
}

const num = (n: number): string => n.toLocaleString();
const ms = (v: number): string => (v < 1 ? `${v.toFixed(2)} ms` : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`);
const titleCase = (s: string): string => s.replace(/[_-]+/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** One floating tooltip per chart, positioned inside the nearest `.ob-chart`. */
function useTip() {
  const [tip, setTip] = useState<{ x: number; y: number; flip: boolean; body: ReactNode } | null>(null);
  const show = (e: MouseEvent<Element>, body: ReactNode) => {
    const box = (e.currentTarget as Element).closest('.ob-chart')?.getBoundingClientRect();
    if (box) setTip({ x: e.clientX - box.left, y: e.clientY - box.top, flip: e.clientX - box.left > box.width * 0.6, body });
  };
  const el = tip ? (
    <div className={`ob-tip ${tip.flip ? 'flip' : ''}`} style={{ left: tip.x, top: tip.y }} role="status">
      {tip.body}
    </div>
  ) : null;
  return { show, hide: () => setTip(null), el };
}

function Legend({ items }: { readonly items: readonly { readonly label: string; readonly color: string }[] }) {
  return (
    <div className="ob-legend">
      {items.map((i) => (
        <span key={i.label}>
          <i style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

/* ---------- 1. Model independence over time ---------- */

interface DayBucket {
  readonly t: number;
  readonly runs: number;
  readonly free: number;
  readonly tokens: number;
  readonly abstained: number;
  readonly byRoute: Record<RouteId, number>;
  readonly share: number;
}

function Independence({ tasks, days }: { readonly tasks: readonly WorkspaceTaskCard[]; readonly days: number }) {
  const tip = useTip();
  const [hover, setHover] = useState<number | null>(null);
  const buckets = useMemo(() => {
    const start = new Date(Date.now() - (days - 1) * DAY);
    start.setHours(0, 0, 0, 0);
    const out: { t: number; runs: number; free: number; tokens: number; abstained: number; byRoute: Record<RouteId, number>; share: number }[] = Array.from({ length: days }, (_, i) => ({
      t: start.getTime() + i * DAY,
      runs: 0,
      free: 0,
      tokens: 0,
      abstained: 0,
      byRoute: { zero_token_wasm: 0, fast_islx: 0, frontier: 0, none: 0 },
      share: 0,
    }));
    for (const x of tasks) {
      const b = out[Math.floor((new Date(x.createdAt).getTime() - start.getTime()) / DAY)];
      if (!b) continue;
      b.runs += 1;
      b.tokens += x.tokensUsed;
      b.byRoute[routeOf(x)] += 1;
      if (isModelFreeReuse(x)) b.free += 1;
      if (outcomeOf(x) === 'abstain') b.abstained += 1;
    }
    let runs = 0;
    let free = 0;
    for (const b of out) {
      runs += b.runs;
      free += b.free;
      b.share = runs ? (free / runs) * 100 : NaN;
    }
    return out as readonly DayBucket[];
  }, [tasks, days]);

  const W = 1180;
  const L = 40;
  const R = 12;
  const TH = 150;
  const BH = 54;
  const GAP = 22;
  const colW = (W - L - R) / buckets.length;
  const x = (i: number) => L + colW * (i + 0.5);
  const yTop = (v: number) => 10 + (1 - v / 100) * (TH - 20);
  const maxRuns = Math.max(1, ...buckets.map((b) => b.runs));
  const bTop = TH + GAP;
  const yBar = (v: number) => bTop + BH - (v / maxRuns) * BH;

  const pts = buckets.map((b, i) => [x(i), b.share] as const).filter(([, v]) => Number.isFinite(v));
  const line = pts.map(([px, v], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${yTop(v).toFixed(1)}`).join('');
  const area = pts.length ? `${line}L${pts[pts.length - 1]![0].toFixed(1)},${yTop(0)}L${pts[0]![0].toFixed(1)},${yTop(0)}Z` : '';
  const fmtDay = (t: number) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const labelEvery = Math.ceil(buckets.length / 7);
  const last = pts[pts.length - 1];

  return (
    <div className="ob-chart">
      <svg viewBox={`0 0 ${W} ${TH + GAP + BH + 22}`} className="ob-svg" onMouseLeave={() => { setHover(null); tip.hide(); }} aria-label="Model-free share over time and daily runs by route">
        <defs>
          <linearGradient id="ob-free" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#3aa877" stopOpacity=".32" />
            <stop offset="1" stopColor="#3aa877" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={v}>
            <line className="ob-gl" x1={L} x2={W - R} y1={yTop(v)} y2={yTop(v)} />
            <text className="ob-axis" x={L - 8} y={yTop(v) + 3} textAnchor="end">
              {v}%
            </text>
          </g>
        ))}
        {area ? <path d={area} fill="url(#ob-free)" /> : null}
        {line ? <path d={line} className="ob-line" stroke="#3aa877" /> : null}
        {last ? (
          <g>
            <circle cx={last[0]} cy={yTop(last[1])} r={4.5} fill="#3aa877" stroke="var(--panel)" strokeWidth={2} />
            <text className="ob-direct" x={Math.min(last[0], W - R - 4)} y={yTop(last[1]) - 10} textAnchor="end">
              {last[1].toFixed(0)}% model-free
            </text>
          </g>
        ) : null}
        {buckets.map((b, i) =>
          b.abstained && Number.isFinite(b.share) ? (
            <path key={`a${i}`} className="ob-abstain" d={`M${x(i)},${yTop(b.share) - 6}l5,5l-5,5l-5,-5z`} />
          ) : null,
        )}
        <text className="ob-axis" x={L - 8} y={bTop + 8} textAnchor="end">
          {maxRuns}
        </text>
        <line className="ob-base" x1={L} x2={W - R} y1={bTop + BH} y2={bTop + BH} />
        {buckets.map((b, i) => {
          let acc = 0;
          return (
            <g key={b.t}>
              {ROUTES.map((r) => {
                const v = b.byRoute[r.id];
                if (!v) return null;
                const y0 = yBar(acc);
                acc += v;
                const y1 = yBar(acc);
                return <rect key={r.id} x={x(i) - Math.max(1, colW * 0.32)} width={Math.max(2, colW * 0.64)} y={y1 + 1} height={Math.max(1, y0 - y1 - 2)} rx={1.5} fill={r.color} />;
              })}
              {i % labelEvery === 0 ? (
                <text className="ob-axis" x={x(i)} y={bTop + BH + 15} textAnchor="middle">
                  {fmtDay(b.t)}
                </text>
              ) : null}
            </g>
          );
        })}
        {hover !== null ? <line className="ob-cross" x1={x(hover)} x2={x(hover)} y1={6} y2={bTop + BH} /> : null}
        {buckets.map((b, i) => (
          <rect
            key={`h${b.t}`}
            x={L + colW * i}
            width={colW}
            y={0}
            height={bTop + BH}
            fill="transparent"
            onMouseMove={(e) => {
              setHover(i);
              tip.show(
                e,
                <>
                  <b>{fmtDay(b.t)}</b>
                  <span>{Number.isFinite(b.share) ? `${b.share.toFixed(0)}% model-free to date` : 'No runs yet'}</span>
                  <span>
                    {plural(b.runs, 'run')} · {num(b.tokens)} tokens
                  </span>
                  {ROUTES.filter((r) => b.byRoute[r.id]).map((r) => (
                    <span key={r.id} className="ob-tip-row">
                      <i style={{ background: r.color }} />
                      {r.label}: {b.byRoute[r.id]}
                    </span>
                  ))}
                  {b.abstained ? <span>◇ {b.abstained} abstained</span> : null}
                </>,
              );
            }}
          />
        ))}
      </svg>
      <Legend items={[...ROUTES.filter((r) => r.id !== 'none'), { label: '◇ Abstained (refused to guess)', color: 'transparent' }]} />
      {tip.el}
    </div>
  );
}

/* ---------- 2. Route → outcome flow ---------- */

function RouteFlow({ tasks }: { readonly tasks: readonly WorkspaceTaskCard[] }) {
  const tip = useTip();
  const [hot, setHot] = useState<string | null>(null);
  const W = 760;
  const H = 250;
  const NW = 10;
  const LX = 170;
  const RX = W - 180;
  const PAD = 12;

  const counts = new Map<string, number>();
  for (const t of tasks) counts.set(`${routeOf(t)}>${outcomeOf(t)}`, (counts.get(`${routeOf(t)}>${outcomeOf(t)}`) ?? 0) + 1);
  const left = ROUTES.map((r) => ({ ...r, n: tasks.filter((t) => routeOf(t) === r.id).length })).filter((r) => r.n);
  const right = OUTCOMES.map((o) => ({ ...o, n: tasks.filter((t) => outcomeOf(t) === o.id).length })).filter((o) => o.n);
  const total = tasks.length || 1;
  const scale = (H - PAD * (Math.max(left.length, right.length) - 1)) / total;
  const place = <T extends { n: number }>(xs: readonly T[]) => {
    const used = xs.reduce((s, v) => s + v.n * scale, 0) + PAD * (xs.length - 1);
    let y = (H - used) / 2;
    return xs.map((v) => {
      const node = { ...v, y, h: v.n * scale };
      y += node.h + PAD;
      return node;
    });
  };
  const L = place(left);
  const Rn = place(right);
  const lOff = new Map(L.map((n) => [n.id, n.y]));
  const rOff = new Map(Rn.map((n) => [n.id, n.y]));
  const bands: { key: string; d: string; color: string; n: number; from: string; to: string }[] = [];
  for (const l of L) {
    for (const r of Rn) {
      const n = counts.get(`${l.id}>${r.id}`) ?? 0;
      if (!n) continue;
      const h = n * scale;
      const y0 = lOff.get(l.id)!;
      const y1 = rOff.get(r.id)!;
      lOff.set(l.id, y0 + h);
      rOff.set(r.id, y1 + h);
      const x0 = LX + NW;
      const x1 = RX;
      const mx = (x0 + x1) / 2;
      bands.push({
        key: `${l.id}>${r.id}`,
        color: l.color,
        n,
        from: l.label,
        to: r.label,
        d: `M${x0},${y0}C${mx},${y0} ${mx},${y1} ${x1},${y1}L${x1},${y1 + h}C${mx},${y1 + h} ${mx},${y0 + h} ${x0},${y0 + h}Z`,
      });
    }
  }

  return (
    <div className="ob-chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="ob-svg" onMouseLeave={() => { setHot(null); tip.hide(); }} aria-label="How requests were routed and how they ended">
        {bands.map((b) => (
          <path
            key={b.key}
            d={b.d}
            fill={b.color}
            className={`ob-band ${hot && hot !== b.key ? 'dim' : ''} ${hot === b.key ? 'hot' : ''}`}
            onMouseMove={(e) => {
              setHot(b.key);
              tip.show(
                e,
                <>
                  <b>
                    {b.from} → {b.to}
                  </b>
                  <span>
                    {plural(b.n, 'run')} · {pct(b.n / total)} of all
                  </span>
                </>,
              );
            }}
          />
        ))}
        {L.map((n) => (
          <g key={n.id}>
            <rect x={LX} y={n.y} width={NW} height={Math.max(2, n.h)} rx={2} fill={n.color} />
            <text className="ob-node" x={LX - 10} y={n.y + n.h / 2 - 2} textAnchor="end">
              {n.label}
            </text>
            <text className="ob-node-sub" x={LX - 10} y={n.y + n.h / 2 + 11} textAnchor="end">
              {n.n} · {pct(n.n / total)}
            </text>
          </g>
        ))}
        {Rn.map((n) => (
          <g key={n.id}>
            <rect x={RX} y={n.y} width={NW} height={Math.max(2, n.h)} rx={2} className="ob-outcome" />
            <text className="ob-node" x={RX + NW + 10} y={n.y + n.h / 2 - 2}>
              {n.label}
            </text>
            <text className="ob-node-sub" x={RX + NW + 10} y={n.y + n.h / 2 + 11}>
              {n.n} · {pct(n.n / total)}
            </text>
          </g>
        ))}
      </svg>
      {tip.el}
    </div>
  );
}

/* ---------- 3. When work happens ---------- */

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function Rhythm({ tasks }: { readonly tasks: readonly WorkspaceTaskCard[] }) {
  const tip = useTip();
  const grid = useMemo(() => {
    const g = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ n: 0, free: 0 })));
    for (const t of tasks) {
      const d = new Date(t.createdAt);
      const c = g[(d.getDay() + 6) % 7]![d.getHours()]!;
      c.n += 1;
      if (isModelFreeReuse(t)) c.free += 1;
    }
    return g;
  }, [tasks]);
  const max = Math.max(1, ...grid.flat().map((c) => c.n));
  const W = 470;
  const LBL = 32;
  const cw = (W - LBL) / 24;
  const ch = 19;
  return (
    <div className="ob-chart">
      <svg viewBox={`0 0 ${W} ${7 * ch + 18}`} className="ob-svg" onMouseLeave={tip.hide} aria-label="Runs by weekday and hour">
        {WEEK.map((d, r) => (
          <text key={d} className="ob-axis" x={LBL - 8} y={r * ch + ch / 2 + 3} textAnchor="end">
            {d}
          </text>
        ))}
        {grid.map((row, r) =>
          row.map((c, h) => (
            <rect
              key={`${r}-${h}`}
              x={LBL + h * cw + 1}
              y={r * ch + 1}
              width={cw - 2}
              height={ch - 2}
              rx={3}
              fill={c.n ? '#3aa877' : '#ffffff'}
              fillOpacity={c.n ? 0.16 + 0.84 * (c.n / max) : 0.035}
              onMouseMove={(e) =>
                tip.show(
                  e,
                  <>
                    <b>
                      {WEEK[r]} {String(h).padStart(2, '0')}:00
                    </b>
                    <span>{c.n ? `${plural(c.n, 'run')} · ${pct(c.free / c.n)} model-free` : 'No runs'}</span>
                  </>,
                )
              }
            />
          )),
        )}
        {[0, 6, 12, 18].map((h) => (
          <text key={h} className="ob-axis" x={LBL + h * cw + 2} y={7 * ch + 14}>
            {String(h).padStart(2, '0')}
          </text>
        ))}
      </svg>
      <div className="ob-ramp">
        <span>Fewer</span>
        {[0.16, 0.37, 0.58, 0.79, 1].map((o) => (
          <i key={o} style={{ opacity: o }} />
        ))}
        <span>More runs</span>
      </div>
      {tip.el}
    </div>
  );
}

/* ---------- 4. Latency distribution ---------- */

const EDGES = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, Infinity];

function Latency({ tasks }: { readonly tasks: readonly WorkspaceTaskCard[] }) {
  const tip = useTip();
  const sorted = tasks.map((t) => t.latencyMs).sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  const binOf = (v: number) => Math.max(0, EDGES.findIndex((e) => v < e) - 1);
  const all = EDGES.slice(0, -1).map((lo, i) => ({ lo, hi: EDGES[i + 1]!, byRoute: { zero_token_wasm: 0, fast_islx: 0, frontier: 0, none: 0 } as Record<RouteId, number>, n: 0 }));
  for (const t of tasks) {
    const b = all[binOf(t.latencyMs)]!;
    b.byRoute[routeOf(t)] += 1;
    b.n += 1;
  }
  const first = Math.max(0, all.findIndex((b) => b.n) - 1);
  const lastIdx = all.length - 1 - [...all].reverse().findIndex((b) => b.n);
  const bins = all.slice(first, Math.min(all.length, lastIdx + 2));
  const W = 470;
  const H = 150;
  const L = 30;
  const bw = (W - L - 8) / Math.max(1, bins.length);
  const max = Math.max(1, ...bins.map((b) => b.n));
  const y = (v: number) => H - (v / max) * (H - 26);
  const xOf = (v: number) => {
    const i = bins.findIndex((b) => v >= b.lo && v < b.hi);
    if (i < 0) return null;
    const b = bins[i]!;
    const frac = Number.isFinite(b.hi) ? (Math.log(Math.max(v, b.lo)) - Math.log(b.lo)) / (Math.log(b.hi) - Math.log(b.lo)) : 0.5;
    return L + bw * (i + frac);
  };
  const marks = [
    { p: 'p50', v: q(0.5) },
    { p: 'p95', v: q(0.95) },
  ];
  return (
    <div className="ob-chart">
      <svg viewBox={`0 0 ${W} ${H + 20}`} className="ob-svg" onMouseLeave={tip.hide} aria-label="Response time distribution by route">
        <line className="ob-base" x1={L} x2={W - 8} y1={H} y2={H} />
        <text className="ob-axis" x={L - 8} y={y(max) + 4} textAnchor="end">
          {max}
        </text>
        {bins.map((b, i) => {
          let acc = 0;
          return (
            <g key={b.lo} onMouseMove={(e) => tip.show(e, <><b>{ms(b.lo)} – {Number.isFinite(b.hi) ? ms(b.hi) : '∞'}</b><span>{plural(b.n, 'run')}</span>{ROUTES.filter((r) => b.byRoute[r.id]).map((r) => <span key={r.id} className="ob-tip-row"><i style={{ background: r.color }} />{r.label}: {b.byRoute[r.id]}</span>)}</>)}>
              <rect x={L + bw * i} width={bw} y={0} height={H} fill="transparent" />
              {ROUTES.map((r) => {
                const v = b.byRoute[r.id];
                if (!v) return null;
                const y0 = y(acc);
                acc += v;
                const y1 = y(acc);
                return <rect key={r.id} x={L + bw * i + 1} width={bw - 2} y={y1 + 1} height={Math.max(1, y0 - y1 - 2)} rx={2} fill={r.color} />;
              })}
              {i % 2 === 0 ? (
                <text className="ob-axis" x={L + bw * i} y={H + 14} textAnchor="middle">
                  {ms(b.lo)}
                </text>
              ) : null}
            </g>
          );
        })}
        {sorted.length
          ? marks.map((m, k) => {
              const mx = xOf(m.v);
              return mx === null ? null : (
                <g key={m.p} pointerEvents="none">
                  <line className="ob-pline" x1={mx} x2={mx} y1={6 + k * 14} y2={H} />
                  <text className="ob-direct" x={mx + 5} y={14 + k * 14}>
                    {m.p} {ms(m.v)}
                  </text>
                </g>
              );
            })
          : null}
      </svg>
      {tip.el}
    </div>
  );
}

/* ---------- 5. Ledger stream ---------- */

const eventIcon = (t: string): string =>
  /REJECT|BLOCK|DENY/i.test(t) ? 'shield' : /ABSTAIN|FAIL/i.test(t) ? 'warning' : /RECEIPT|VERIF|SHIP/i.test(t) ? 'checkcircle' : /REFLEX/i.test(t) ? 'bolt' : /CAPAB|CRYSTAL|SKILL/i.test(t) ? 'box' : /APPROV/i.test(t) ? 'lock' : 'dots';

function LedgerStream({ ctx }: { readonly ctx: V4Ctx }) {
  const { timeline, bridgeMode } = ctx.snap;
  const [open, setOpen] = useState<number | null>(null);
  const events: readonly TimelineEvent[] = [...timeline.events].reverse().slice(0, 14);
  const live = bridgeMode === 'electron-live';
  return (
    <div className="panel ob-ledger">
      <PanelHead title="Activity log">
        <span className="row tiny muted">
          <span className={`ob-live ${live ? 'on' : ''}`} />
          {live ? 'Live' : 'Preview'} · #{timeline.seq} · {timeline.ledgerValid ? 'chain valid' : 'chain unverified'}
        </span>
      </PanelHead>
      <div className="ob-stream">
        {events.length === 0 ? <div className="empty">No ledger events yet.</div> : null}
        {events.map((e) => {
          const bad = /REJECT|BLOCK|DENY|ABSTAIN|FAIL/i.test(e.transitionType);
          return (
            <div key={e.seq} className={`ob-ev ${bad ? 'bad' : ''} ${open === e.seq ? 'open' : ''}`}>
              <button type="button" className="ob-ev-head" aria-expanded={open === e.seq} onClick={() => setOpen(open === e.seq ? null : e.seq)}>
                <span className="ob-ev-ico">
                  <Icon name={eventIcon(e.transitionType)} />
                </span>
                <span className="stretch">
                  <b>{titleCase(e.transitionType)}</b>
                  <small>
                    {e.actor} · {e.changedEntities.map((c) => c.entityType).slice(0, 2).join(', ') || 'no entity change'}
                  </small>
                </span>
                <time>{clock(e.timestamp)}</time>
              </button>
              {open === e.seq ? (
                <dl className="ob-ev-body">
                  <dt>Seq</dt>
                  <dd className="mono">#{e.seq}</dd>
                  <dt>Hash</dt>
                  <dd className="mono">{short(e.eventHash, 8)}</dd>
                  <dt>Prev</dt>
                  <dd className="mono">{short(e.prevEventHash, 8)}</dd>
                  <dt>Scope</dt>
                  <dd>{e.authorityScope}</dd>
                  <dt>Assurance</dt>
                  <dd>{e.assuranceTier}</dd>
                  {e.changedEntities.length ? (
                    <>
                      <dt>Changed</dt>
                      <dd>
                        {e.changedEntities.slice(0, 4).map((c) => (
                          <div key={`${c.entityType}:${c.entityId}`} className="mono">
                            {c.action} {c.entityType}:{short(c.entityId, 6)}
                          </div>
                        ))}
                      </dd>
                    </>
                  ) : null}
                </dl>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- Page ---------- */

/** Settings → Run history. `embedded`: the Settings section supplies the title, so the page chrome drops to the action row. */
export function ObservatoryPage({ ctx, embedded = false }: { readonly ctx: V4Ctx; readonly embedded?: boolean }) {
  const { snap } = ctx;
  const econ = snap.economics;
  const [range, setRange] = useState<Range>('30d');
  const { inRange, editHistory } = useMemo(() => {
    const now = Date.now();
    const since = now - RANGES[range] * DAY;
    const within = (iso: string) => {
      const time = Date.parse(iso);
      return time >= since && time <= now;
    };
    return {
      inRange: snap.tasks.filter(x => within(x.createdAt)),
      editHistory: econ.editHistory && { ...econ.editHistory, runs: econ.editHistory.runs.filter(r => within(r.at)) },
    };
  }, [snap.tasks, econ.editHistory, range]);

  const lat = inRange.map((x) => x.latencyMs).sort((a, b) => a - b);
  const mid = Math.floor(lat.length / 2);
  const median = lat.length ? (lat[mid]! + lat[Math.floor((lat.length - 1) / 2)]!) / 2 : 0;
  const abstained = inRange.filter((x) => outcomeOf(x) === 'abstain').length;
  const byClass = Object.entries(
    snap.capabilities.reduce<Record<string, number>>((acc, c) => {
      const k = c.assuranceClass ? ASSURANCE_CLASS_LABELS[c.assuranceClass] : c.assuranceTier;
      acc[k] = (acc[k] ?? 0) + 1;
      return acc;
    }, {}),
  ).sort((a, b) => b[1] - a[1]);
  const classMax = Math.max(1, ...byClass.map(([, v]) => v));
  const empty = inRange.length === 0;

  const actions = (
          <>
            <Btn icon="download" onClick={() => exportMetrics(range, inRange, econ, editHistory)} title="Download grouped outcomes for this period and current session totals">
              Export metrics
            </Btn>
            <div className="seg">
              {(Object.keys(RANGES) as Range[]).map((x) => (
                <button key={x} type="button" className={x === range ? 'active' : ''} onClick={() => setRange(x)}>
                  {x}
                </button>
              ))}
            </div>
          </>
  );
  return (
    <div className={embedded ? 'ob-page is-embedded' : 'page ob-page'}>
      {embedded && !snap.tasks.length && !econ.totalRuns && !econ.verifiedReceiptsCount && !editHistory?.runs.length ? null : embedded ? <div className="row ob-actions">{actions}</div> : <PageHead label="Intelligence telemetry" title="Observatory" desc="Where work goes, what it costs, and how much of it no longer needs a model." actions={actions} />}
      {!empty || econ.totalRuns || econ.verifiedReceiptsCount ? <div className="metric-grid">
        <Metric name="Without a model" value={econ.totalRuns ? pct(econ.zeroTokenHits / econ.totalRuns) : '—'} foot={`${econ.zeroTokenHits} of ${plural(econ.totalRuns, 'run')}`} icon="cpu" cls="green" />
        <Metric name="Verified receipts" value={num(econ.verifiedReceiptsCount)} foot="Signed and checked" icon="authority" />
        <Metric name="Median response" value={empty ? '—' : ms(median)} foot={`${inRange.length} runs in ${range}`} icon="clock" />
        <Metric name="Declined to guess" value={num(abstained)} foot={`Last ${RANGES[range]} days`} icon="warning" />
      </div> : null}

      {empty ? (
        <div className="ob-empty">
          <Horizon />
          <strong>No runs in the last {RANGES[range]} days</strong>
          <span>Run a task to see timing and results.</span>
          <Btn icon="work" onClick={() => ctx.go('work')}>Open Command</Btn>
        </div>
      ) : (
        <div className="panel ob-hero">
          <PanelHead title="Work done without a model">
            <span className="tiny muted">Share of runs that reused saved work. The bars are runs per day.</span>
          </PanelHead>
          <Independence tasks={inRange} days={RANGES[range]} />
        </div>
      )}

      {!empty && <div className="ob-col">
          <div className="panel">
            <PanelHead title="How runs ended">
              <Tag>{plural(inRange.length, 'run')}</Tag>
            </PanelHead>
            <RouteFlow tasks={inRange} />
          </div>
          <div className="two">
            <div className="panel">
              <PanelHead title="When work happens">
                <span className="tiny muted">By weekday and hour</span>
              </PanelHead>
              <Rhythm tasks={inRange} />
            </div>
            <div className="panel">
              <PanelHead title="Response time">
                <span className="tiny muted">Log scale</span>
              </PanelHead>
              <Latency tasks={inRange} />
            </div>
          </div>
      </div>}

      {empty && editHistory?.status === 'ready' && !editHistory.runs.length ? null : <NativeEdits history={editHistory} />}

      <details className="view-more">
        <summary>Activity log and verified skills</summary>
        <div className="ob-ledger-only"><LedgerStream ctx={ctx} /></div>

        <div className={embedded ? "ob-bottom" : "two ob-bottom"}>
          <div className="panel">
            <PanelHead title="Verified skills">
              <Tag>{plural(snap.capabilities.length, 'skill')}</Tag>
            </PanelHead>
            <div className="panel-body">
              {byClass.length === 0 ? <div className="tiny muted">No verified skills yet.</div> : null}
              {byClass.map(([k, v]) => (
                <div key={k} className="ob-class">
                  <span className="stretch">{k}</span>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${(v / classMax) * 100}%`, background: '#3aa877' }} />
                  </div>
                  <span className="mono">{v}</span>
                </div>
              ))}
            </div>
          </div>
          {embedded ? null : (
            <div className="panel">
              <PanelHead title="Code map">
                <span className="tiny muted">{snap.project.name}</span>
              </PanelHead>
              <CodeAtlas3D root={snap.project.repoPath} onOpen={(r) => void ctx.openProject(r)} />
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
