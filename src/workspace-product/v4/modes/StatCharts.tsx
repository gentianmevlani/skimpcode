/**
 * The charts of Home › Stats. Each one draws only numbers a public board published: a place on a shared scale for ratings (an Elo has no
 * zero, so it never gets a bar), a bar from zero for shares and indexes, and one color that darkens for the score table.
 */
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import type { MediaStatBoard, MediaStatRow } from '../../../../shared/ai-stats';
import { ARENAS, INDEXES, type ArenaId, type IndexId } from '../../../../shared/model-bench';
import { shortModelName, type OpenRouterModel } from '../desktop';
import type { V4Ctx } from '../model';
import { PROVIDER_LOGOS } from '../provider-logos';

type Model = OpenRouterModel;
type Keep = (m: Model) => boolean;
const all: Keep = () => true;
const FIRST_ROWS = 10;

export const makerOf = (m: Model): string => (m.name.includes(': ') ? m.name.split(': ')[0]! : m.provider);
export const nameOf = (m: Model): string => shortModelName(m, m.id);
export const scoreOf = (m: Model, id: IndexId): number | undefined => m.bench?.scores?.[id];
const iq = (m: Model): number => scoreOf(m, 'intelligence') ?? -1;
/** Dollars per million tokens at three parts read to one part written, the mix Artificial Analysis compares prices with. */
const priceOf = (m: Model): number => (3 * (m.promptUsdPerM ?? 0) + (m.completionUsdPerM ?? 0)) / 4;

export const usd = (n: number | null | undefined): string => (n == null ? '–' : n === 0 ? 'Free' : `$${n < 0.1 ? n.toFixed(3) : n < 10 ? n.toFixed(2) : n.toFixed(0)}`);
const tokens = (n: number | null | undefined): string => (!n ? '–' : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}K`);
const day = (at: number): string => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const ALIAS: Readonly<Record<string, string>> = { xai: 'grok', spacexsi: 'grok' };
export function Mark({ of }: { readonly of: string }) {
  const key = of.toLowerCase().replace(/[^a-z]/g, ''), logo = PROVIDER_LOGOS[ALIAS[key] ?? key];
  return <span className="st-mark" aria-hidden="true">{logo ? <svg viewBox="0 0 24 24">{logo.paths.map((d) => <path key={d.slice(0, 24)} d={d} />)}</svg> : of[0]}</span>;
}

function Name({ name, maker, open }: { readonly name: string; readonly maker: string; readonly open?: boolean }) {
  return <span className="st-name"><Mark of={maker} /><span><strong title={name}>{name}</strong><small>{maker}{open ? <em>Open</em> : null}</small></span></span>;
}

export function Card({ title, about, aside, children, className = '', testId }: { readonly title: string; readonly about?: ReactNode; readonly aside?: ReactNode; readonly children: ReactNode; readonly className?: string; readonly testId?: string }) {
  return (
    <section className={`hp-card st-card ${className}`} aria-label={title} data-testid={testId}>
      <header><div><h2>{title}</h2>{about ? <p>{about}</p> : null}</div>{aside}</header>
      {children}
    </section>
  );
}

const More = ({ open, total, onClick, testId }: { readonly open: boolean; readonly total: number; readonly onClick: () => void; readonly testId?: string }) =>
  total > FIRST_ROWS ? <button type="button" className="hp-btn" aria-expanded={open} data-testid={testId} onClick={onClick}>{open ? `Show top ${FIRST_ROWS}` : `Show all ${total}`}</button> : null;

/** Charts are drawn at their real size, so text and dots stay the same size in a narrow window. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null), [width, setWidth] = useState(900);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => { if (el.clientWidth) setWidth(el.clientWidth); };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return [ref, width] as const;
}

interface Dot { readonly m: Model; readonly x: number; readonly y: number }
/** The dot nearest the pointer, so nobody has to land on a few pixels. */
function nearest(e: PointerEvent<SVGSVGElement>, dots: readonly Dot[], W: number): Dot | null {
  const box = e.currentTarget.getBoundingClientRect(), k = box.width ? W / box.width : 1, x = (e.clientX - box.left) * k, y = (e.clientY - box.top) * k;
  const far = (d: Dot) => Math.hypot(d.x - x, d.y - y), best = dots.reduce<Dot | null>((a, d) => (a && far(a) <= far(d) ? a : d), null);
  return best && far(best) < 48 ? best : null;
}
const stairs = (dots: readonly Dot[], end: number): string => dots.map((d, i) => (i ? `H${d.x}V${d.y}` : `M${d.x} ${d.y}`)).join('') + `H${end}`;

/* ---------------- intelligence against price ---------------- */

/** From cheap to dear, the models that nothing cheaper is as smart as. */
export function valueLine(models: readonly Model[]): Model[] {
  let best = -1;
  return [...models].sort((a, b) => priceOf(a) - priceOf(b) || iq(b) - iq(a)).filter((m) => { const up = iq(m) > best; if (up) best = iq(m); return up; });
}

export function SmartMap({ models, keep = all, ctx, empty }: { readonly models: readonly Model[]; readonly keep?: Keep; readonly ctx: V4Ctx; readonly empty: string }) {
  const [box, W] = useWidth(), H = 460, P = { l: 34, r: 18, t: 22, b: 46 };
  const [over, setOver] = useState<Model | null>(null), [picked, setPicked] = useState<Model | null>(null);
  const scored = useMemo(() => models.filter((m) => iq(m) >= 0 && priceOf(m) > 0), [models]);
  const line = useMemo(() => valueLine(scored), [scored]);
  const map = useMemo(() => {
    if (!scored.length) return null;
    const prices = scored.map(priceOf), low = Math.log10(Math.min(...prices) / 1.5), high = Math.log10(Math.max(...prices) * 1.25), top = Math.ceil((Math.max(...scored.map(iq)) + 4) / 10) * 10;
    const x = (usd: number) => P.l + ((Math.log10(usd) - low) / (high - low)) * (W - P.l - P.r), y = (v: number) => H - P.b - (v / top) * (H - P.t - P.b);
    return { x, y, dots: scored.map((m) => ({ m, x: x(priceOf(m)), y: y(iq(m)) })), ticks: [0.03, 0.1, 0.3, 1, 3, 10, 30, 100].filter((t) => Math.log10(t) > low && Math.log10(t) < high), levels: Array.from({ length: top / 10 + 1 }, (_, i) => i * 10).filter((v) => v % 20 === 0) };
  }, [scored, W]);
  const shown = over ?? picked ?? line.at(-1) ?? null;
  const byPrice = useMemo(() => [...scored].sort((a, b) => priceOf(a) - priceOf(b)), [scored]);
  // Nothing sits above and to the left of a model on the line, so its name goes there, unless it would touch the last one.
  const labels = useMemo(() => {
    let last = Infinity;
    return !map ? [] : line.map((m) => map.dots.find((d) => d.m === m)!).filter((d) => { const room = last - d.y > 17 && d.x - nameOf(d.m).length * 6.4 - 12 > P.l; if (room) last = d.y; return room; });
  }, [map, line]);
  return (
    <Card title="Intelligence for the price" className="st-map" about={map ? 'Higher is smarter, further left is cheaper. The line joins the models that nothing cheaper can match.' : undefined}
      aside={<ul className="st-legend"><li><i />Closed</li><li><i data-open />Open weights</li></ul>}>
      <div className="st-map__body">
        <div ref={box} className="st-plot">{map ? (
          <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={`${scored.length} models by intelligence and price. Use the arrow keys to step through them by price.`} tabIndex={0}
            onPointerMove={(e) => setOver(nearest(e, map.dots, W)?.m ?? null)} onPointerLeave={() => setOver(null)} onClick={() => { if (over) setPicked(over); }}
            onKeyDown={(e) => { const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (step && shown) { e.preventDefault(); setPicked(byPrice[Math.max(0, Math.min(byPrice.length - 1, byPrice.indexOf(shown) + step))]!); } }}>
            {map.levels.map((v) => <g key={v}><path className="st-grid" d={`M${P.l} ${map.y(v)}H${W - P.r}`} /><text x={P.l - 8} y={map.y(v) + 4} textAnchor="end">{v}</text></g>)}
            {map.ticks.map((t) => <text key={t} x={map.x(t)} y={H - 24} textAnchor="middle">${t}</text>)}
            <text x={W - P.r} y={H - 5} textAnchor="end">Dollars per million tokens, three parts read to one part written</text>
            <path className="st-under" d={`${stairs(line.map((m) => map.dots.find((d) => d.m === m)!), W - P.r)}V${H - P.b}H${map.x(priceOf(line[0]!))}Z`} />
            <path className="st-line" pathLength={1} d={stairs(line.map((m) => map.dots.find((d) => d.m === m)!), W - P.r)} />
            {map.dots.map((d) => <circle key={d.m.id} cx={d.x} cy={d.y} r={line.includes(d.m) ? 6 : 4.5} data-open={d.m.openWeight || undefined} data-off={!keep(d.m) || undefined} data-on={shown === d.m || undefined} />)}
            {labels.map((d) => <text key={d.m.id} className="st-label" x={d.x - 9} y={d.y - 8} textAnchor="end">{nameOf(d.m)}</text>)}
          </svg>
        ) : <p className="hp-none" role="status">{empty}</p>}</div>
        {shown ? <Sheet m={shown} models={models} scored={scored} line={line} ctx={ctx} /> : null}
      </div>
    </Card>
  );
}

/** One model, read across every index it has a score on. The notch is the best score any model got. */
function Sheet({ m, models, scored, line, ctx }: { readonly m: Model; readonly models: readonly Model[]; readonly scored: readonly Model[]; readonly line: readonly Model[]; readonly ctx: V4Ctx }) {
  const best = useMemo(() => Object.fromEntries(INDEXES.map(({ id }) => [id, Math.max(0, ...models.map((x) => scoreOf(x, id) ?? 0))])) as Record<IndexId, number>, [models]);
  const rank = 1 + scored.filter((x) => iq(x) > iq(m)).length, better = line.includes(m) ? null : line.filter((x) => priceOf(x) <= priceOf(m)).at(-1);
  return (
    <div className="st-sheet" aria-live="polite">
      <div className="st-sheet__name"><Mark of={makerOf(m)} /><div><small>{makerOf(m)}{m.openWeight ? ', open weights' : ''}</small><h3>{nameOf(m)}</h3></div></div>
      <p>Number {rank} of {scored.length} for intelligence. {better ? `${nameOf(better)} is as smart or smarter and costs no more.` : 'Nothing cheaper is as smart.'}</p>
      <dl><div><dt>Reads</dt><dd>{usd(m.promptUsdPerM)}</dd></div><div><dt>Writes</dt><dd>{usd(m.completionUsdPerM)}</dd></div><div><dt>At once</dt><dd>{tokens(m.context)}</dd></div></dl>
      <ul>{INDEXES.map(({ id, label, about }) => { const v = scoreOf(m, id); return v === undefined ? null : <li key={id} title={about}><span>{label}</span><span className="st-meter"><i style={{ width: `${v}%` }} /><b style={{ left: `${best[id]}%` }} /></span><strong>{v}</strong></li>; })}</ul>
      <button type="button" className="hp-btn is-main" data-testid="stats-use-model" onClick={() => useModel(ctx, m)}>Use this model</button>
    </div>
  );
}
const useModel = (ctx: V4Ctx, m: Model) => ctx.draft(`Use ${m.name} (OpenRouter id "${m.id}") in this project. Check its current documentation first and put the model name in one setting so it is easy to swap.`);

/* ---------------- best closed against best open, over time ---------------- */

/** Each model that was the smartest of its kind on the day it was listed. */
export function records(models: readonly Model[], open: boolean): Model[] {
  let best = -1;
  return models.filter((m) => m.created && iq(m) >= 0 && Boolean(m.openWeight) === open).sort((a, b) => a.created! - b.created!).filter((m) => { const up = iq(m) > best; if (up) best = iq(m); return up; });
}

export function Race({ models, empty }: { readonly models: readonly Model[]; readonly empty: string }) {
  const [box, W] = useWidth(), H = 330, P = { l: 34, r: 148, t: 20, b: 30 };
  const [over, setOver] = useState<Dot | null>(null);
  const race = useMemo(() => {
    const dated = models.filter((m) => m.created && iq(m) >= 0), lanes = [records(dated, false), records(dated, true)];
    if (!lanes[0]!.length || !lanes[1]!.length) return null;
    const from = Math.min(...dated.map((m) => m.created!)), to = Math.max(...dated.map((m) => m.created!), from + 86_400_000), top = Math.ceil((Math.max(...dated.map(iq)) + 2) / 10) * 10;
    const at = (m: Model): Dot => ({ m, x: P.l + 6 + ((m.created! - from) / (to - from)) * (W - P.l - P.r - 12), y: H - P.b - (iq(m) / top) * (H - P.t - P.b) });
    const months: Date[] = [];
    for (const d = new Date(new Date(from).getFullYear(), new Date(from).getMonth() + 1, 1); d.getTime() < to; d.setMonth(d.getMonth() + 1)) months.push(new Date(d));
    return { lanes: lanes.map((l) => l.map(at)), rest: dated.filter((m) => !lanes.flat().includes(m)).map(at), months: months.map((d) => ({ d, x: at({ created: d.getTime(), bench: { scores: { intelligence: 0 } } } as unknown as Model).x })), levels: Array.from({ length: top / 20 + 1 }, (_, i) => i * 20).map((v) => ({ v, y: H - P.b - (v / top) * (H - P.t - P.b) })) };
  }, [models, W]);
  const ends = race?.lanes.map((l) => l.at(-1)!), gap = ends ? iq(ends[0]!.m) - iq(ends[1]!.m) : 0;
  return (
    <Card title="Closed models against open ones" about={ends ? gap > 0 ? `${nameOf(ends[1]!.m)} is the smartest model with open weights, ${gap} points behind ${nameOf(ends[0]!.m)}.` : `${nameOf(ends[1]!.m)}, with open weights, has caught up with the best closed model.` : undefined}>
      <div ref={box} className="st-plot">{race && ends ? (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Best intelligence score over time. Closed: ${iq(ends[0]!.m)}. Open weights: ${iq(ends[1]!.m)}.`} onPointerMove={(e) => setOver(nearest(e, [...race.lanes.flat(), ...race.rest], W))} onPointerLeave={() => setOver(null)}>
            {race.levels.map(({ v, y }) => <g key={v}><path className="st-grid" d={`M${P.l} ${y}H${W - P.r}`} /><text x={P.l - 8} y={y + 4} textAnchor="end">{v}</text></g>)}
            {race.months.map(({ d, x }) => <text key={d.getTime()} x={x} y={H - 8} textAnchor="middle">{d.toLocaleDateString(undefined, { month: 'short' })}</text>)}
            {race.rest.map((d) => <circle key={d.m.id} className="st-faint" cx={d.x} cy={d.y} r={3} />)}
            {race.lanes.map((lane, i) => <g key={i} data-lane={i ? 'open' : 'closed'}><path className="st-line" pathLength={1} d={stairs(lane, W - P.r)} />{lane.map((d) => <circle key={d.m.id} cx={d.x} cy={d.y} r={5} data-open={i ? true : undefined} data-on={over?.m === d.m || undefined} />)}</g>)}
            {ends.map((d, i) => <g key={i}><text className="st-label" x={W - P.r + 10} y={d.y}>{nameOf(d.m)}</text><text x={W - P.r + 10} y={d.y + 16}>{iq(d.m)}, {i ? 'open weights' : 'closed'}</text></g>)}
          </svg>
          {over ? <span className="st-tip" style={{ left: `${(over.x / W) * 100}%`, top: over.y }} data-edge={over.x > W * .6 ? 'end' : undefined}><b>{nameOf(over.m)}</b>{iq(over.m)}, listed {day(over.m.created!)}</span> : null}
        </>
      ) : <p className="hp-none" role="status">{empty}</p>}</div>
      <footer><small>Models OpenRouter still lists, on the day it listed them.</small></footer>
    </Card>
  );
}

/* ---------------- labs ---------------- */

export function Labs({ models, empty }: { readonly models: readonly Model[]; readonly empty: string }) {
  const labs = useMemo(() => {
    const by = new Map<string, Model[]>();
    for (const m of models) if (iq(m) >= 0) by.set(makerOf(m), [...(by.get(makerOf(m)) ?? []), m]);
    return [...by].map(([lab, list]) => ({ lab, best: list.reduce((a, b) => (iq(b) > iq(a) ? b : a)), count: list.length })).sort((a, b) => iq(b.best) - iq(a.best));
  }, [models]);
  return (
    <Card title="The best each lab has" about={labs.length ? `${labs.length} labs have a model with an intelligence score.` : undefined}>
      {labs.length ? <ol className="st-labs">{labs.slice(0, FIRST_ROWS).map(({ lab, best, count }) => (
        <li key={lab} title={`${count} ${count === 1 ? 'model' : 'models'} scored`}><Mark of={lab} /><span><strong>{lab}</strong><small>{nameOf(best)}</small></span><span className="st-meter"><i style={{ width: `${iq(best)}%` }} /></span><b>{iq(best)}</b></li>
      ))}</ol> : <p className="hp-none" role="status">{empty}</p>}
    </Card>
  );
}

/* ---------------- every model by every benchmark ---------------- */

export function BenchTable({ models, keep = all, ctx, empty }: { readonly models: readonly Model[]; readonly keep?: Keep; readonly ctx: V4Ctx; readonly empty: string }) {
  const [by, setBy] = useState<IndexId>('intelligence'), [open, setOpen] = useState(false);
  const range = useMemo(() => Object.fromEntries(INDEXES.map(({ id }) => { const v = models.map((m) => scoreOf(m, id)).filter((n) => n !== undefined); return [id, [Math.min(...v), Math.max(...v)]]; })) as unknown as Record<IndexId, readonly [number, number]>, [models]);
  const ranked = useMemo(() => models.filter((m) => scoreOf(m, by) !== undefined).sort((a, b) => scoreOf(b, by)! - scoreOf(a, by)! || iq(b) - iq(a)).map((m, _, list) => ({ m, rank: 1 + list.findIndex((x) => scoreOf(x, by) === scoreOf(m, by)) })), [models, by]);
  const found = ranked.filter(({ m }) => keep(m)), picked = INDEXES.find((i) => i.id === by)!;
  return (
    <Card title="Every benchmark, side by side" className="st-bench" about={<><strong>{picked.label}.</strong> {picked.about}</>} aside={<span className="st-key">Lower<i />Higher in its column</span>}>
      {found.length ? <div className="st-scroll"><table className="st-table">
        <thead><tr><th scope="col">#</th><th scope="col">Model</th>{INDEXES.map(({ id, label, about }) => <th key={id} scope="col" aria-sort={by === id ? 'descending' : undefined}><button type="button" title={about} data-testid={`stats-sort-${id}`} onClick={() => setBy(id)}>{label}</button></th>)}<th scope="col">Reads</th><th scope="col">Writes</th><th scope="col">At once</th><th aria-label="Use" /></tr></thead>
        <tbody>{(open ? found : found.slice(0, FIRST_ROWS)).map(({ m, rank }) => (
          <tr key={m.id}>
            <td>{rank}</td><th scope="row"><Name name={nameOf(m)} maker={makerOf(m)} open={m.openWeight} /></th>
            {INDEXES.map(({ id }) => { const v = scoreOf(m, id), [lo, hi] = range[id]; return v === undefined ? <td key={id} className="st-none">–</td> : <td key={id} className="st-heat" data-best={v === hi || undefined} style={{ '--k': hi > lo ? (v - lo) / (hi - lo) : 1 } as CSSProperties}><span>{v}</span></td>; })}
            <td>{usd(m.promptUsdPerM)}</td><td>{usd(m.completionUsdPerM)}</td><td>{tokens(m.context)}</td><td><button type="button" className="mc-quiet" aria-label={`Use ${nameOf(m)}`} onClick={() => useModel(ctx, m)}>Use</button></td>
          </tr>
        ))}</tbody>
      </table></div> : <p className="hp-none" role="status">{ranked.length ? 'No model here matches your search.' : empty}</p>}
      {found.length ? <footer><small>Scores by Artificial Analysis, 0 to 100. Outlined is the best anyone has. Prices are per million tokens, from OpenRouter.</small><More open={open} total={found.length} onClick={() => setOpen(!open)} testId="stats-more-bench" /></footer> : null}
    </Card>
  );
}

/* ---------------- Design Arena ---------------- */

export function ArenaBoard({ models, keep = all, empty }: { readonly models: readonly Model[]; readonly keep?: Keep; readonly empty: string }) {
  const [at, setAt] = useState<ArenaId>('models/codecategories'), [open, setOpen] = useState(false);
  const boards = useMemo(() => new Map(ARENAS.map(({ id }) => [id, models.filter((m) => m.bench?.arena?.[id]).sort((a, b) => b.bench!.arena![id]!.elo - a.bench!.arena![id]!.elo)])), [models]);
  const ranked = boards.get(at)!.map((m, i) => ({ m, rank: i + 1, ...m.bench!.arena![at]! })), found = ranked.filter(({ m }) => keep(m));
  const pick = (title: string, agents: boolean) => (
    <div role="group" aria-label={title}><small>{title}</small>{ARENAS.filter(({ id }) => id.startsWith('agents/') === agents && boards.get(id)!.length).map(({ id, label }) => (
      <button key={id} type="button" aria-pressed={at === id} data-testid={`stats-arena-${id}`} onClick={() => setAt(id)}><span>{label}</span><small>{nameOf(boards.get(id)![0]!)}</small></button>
    ))}</div>
  );
  return (
    <Card title="What people prefer" className="st-arena" about="Design Arena shows two results from the same prompt and asks which is better, without naming the models.">
      {ranked.length ? <div className="st-arena__body">
        <nav aria-label="Kind of work">{pick('From one prompt', false)}{pick('Working step by step', true)}</nav>
        <div>
          {found.length ? <div className="st-scroll"><table className="st-table">
            <thead><tr><th scope="col">#</th><th scope="col">Model</th><th scope="col" colSpan={2}>Matches won</th><th scope="col">Elo</th><th scope="col">Writes</th></tr></thead>
            <tbody>{(open ? found : found.slice(0, FIRST_ROWS)).map(({ m, rank, elo, win }) => (
              <tr key={m.id}><td>{rank}</td><th scope="row"><Name name={nameOf(m)} maker={makerOf(m)} open={m.openWeight} /></th><td className="st-wide"><span className="st-meter is-half"><i style={{ width: `${win ?? 0}%` }} /></span></td><td>{win === null ? '–' : `${Math.round(win)}%`}</td><td><strong>{Math.round(elo)}</strong></td><td>{usd(m.completionUsdPerM)}</td></tr>
            ))}</tbody>
          </table></div> : <p className="hp-none" role="status">No model here matches your search.</p>}
          <footer><small>The notch is half. Elo also counts how strong the other model was, so it decides the order.</small><More open={open} total={found.length} onClick={() => setOpen(!open)} testId="stats-more-arena" /></footer>
        </div>
      </div> : <p className="hp-none" role="status">{empty}</p>}
    </Card>
  );
}

/* ---------------- voice, video, image, music ---------------- */

/** How many of the first models have a likely range that reaches the winner's. 1 when the board gives no ranges. */
export function tiedWithFirst(rows: readonly MediaStatRow[]): number {
  const low = rows[0]?.ciLow;
  if (low == null) return Math.min(1, rows.length);
  const next = rows.findIndex((r) => r.ciHigh == null || r.ciHigh < low);
  return next < 0 ? rows.length : next;
}

export const mediaScore = (board: MediaStatBoard, row: MediaStatRow): string => (board.higherIsBetter ? `${Math.round(row.score)}` : `${row.score.toFixed(2)}%`);

export function MediaBoard({ board, query, openOnly, onRetry }: { readonly board: MediaStatBoard; readonly query: string; readonly openOnly: boolean; readonly onRetry: () => void }) {
  const [open, setOpen] = useState(false), needle = query.trim().toLowerCase();
  const found = board.items.filter((r) => (!openOnly || r.openWeights) && (!needle || `${r.name} ${r.creator}`.toLowerCase().includes(needle)));
  const shown = open ? found : found.slice(0, FIRST_ROWS), elo = board.higherIsBetter, votes = shown.some((r) => r.appearances), tied = tiedWithFirst(board.items);
  const lo = elo ? Math.min(...shown.map((r) => r.ciLow ?? r.score)) : 0, hi = Math.max(...shown.map((r) => (elo ? r.ciHigh ?? r.score : r.score))), at = (v: number) => (hi > lo ? ((v - lo) / (hi - lo)) * 100 : 50);
  return (
    <Card title={board.title} about={board.subtitle} testId={`stats-board-${board.id}`} aside={<a className="mc-quiet" href={board.sourceUrl} target="_blank" rel="noreferrer">{board.sourceName}</a>}>
      {board.error ? <p className="st-warn" role="status">{board.error} <button type="button" onClick={onRetry}>Try again</button></p> : null}
      {shown.length ? (
        <>
          <div className="st-scroll"><table className="st-table">
            <thead><tr><th scope="col">#</th><th scope="col">Model</th><th scope="col" className="st-axis"><span>{Math.round(lo)}{elo ? '' : '%'}</span><span>{elo ? Math.round(hi) : `${hi.toFixed(1)}%`}</span></th><th scope="col">{elo ? 'Elo' : 'Words wrong'}</th>{votes ? <th scope="col">Votes</th> : null}<th scope="col">Price</th><th scope="col">{board.id === 'stt' ? 'Speed' : board.id === 'tts' ? 'Voices' : 'Released'}</th></tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={r.id} title={r.ciLow != null && r.ciHigh != null ? `${r.name}: ${Math.round(r.score)}, likely between ${Math.round(r.ciLow)} and ${Math.round(r.ciHigh)}` : undefined}>
                <td>{r.rank}</td><th scope="row"><Name name={r.name} maker={r.creator} open={r.openWeights} /></th>
                <td className="st-wide">{elo ? <span className="st-range">{r.ciLow != null && r.ciHigh != null ? <i style={{ left: `${at(r.ciLow)}%`, width: `${at(r.ciHigh) - at(r.ciLow)}%` }} /> : null}<b style={{ left: `${at(r.score)}%` }} /></span> : <span className="st-meter"><i style={{ width: `${at(r.score)}%` }} /></span>}</td>
                <td><strong>{mediaScore(board, r)}</strong></td>{votes ? <td>{r.appearances?.toLocaleString() ?? '–'}</td> : null}<td>{r.priceLabel ?? '–'}</td><td>{(board.id === 'tts' ? r.detail?.replace(/ voices?$/, '') : r.detail) ?? r.released ?? '–'}</td>
              </tr>
            ))}</tbody>
          </table></div>
          <footer><small>{!elo ? 'A shorter bar is better.' : tied > 1 ? `The line is the likely range. By that, the first ${tied} are too close to call.` : 'The line is the likely range.'}</small><More open={open} total={found.length} onClick={() => setOpen(!open)} testId={`stats-more-${board.id}`} /></footer>
        </>
      ) : board.error ? null : <p className="hp-none" role="status">{board.items.length ? 'No model here matches your search.' : 'Reading the latest results…'}</p>}
    </Card>
  );
}
