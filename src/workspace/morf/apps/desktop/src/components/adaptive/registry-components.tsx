// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * The trusted components Jargonaut may place (shared/adaptive-workspace.ts REGISTRY). Each renders rows it is
 * handed; none fetches, none runs model output. A type missing here cannot reach the screen.
 *
 * Every renderer answers the room it is given: compact shows the one thing that matters, standard the
 * working set, expanded the related records. Only fields the app's capabilities declare are rendered,
 * and a reference to another record shows that record's name, never its id.
 */
import { MotionConfig, motion } from 'motion/react';
import type { ReactNode } from 'react';

import type { Row } from '../../../shared/adaptive-data';
import { DEAL_STAGES, weekBounds } from '../../../shared/adaptive-data';
import type { ComponentType, ProjectCapabilities, WorkspaceComponent } from '../../../shared/adaptive-workspace';

/** How much a section shows, chosen from the width it was given: compact (<=4 of 12), expanded (>=8), else standard. */
export type Variant = 'compact' | 'standard' | 'expanded';
export const variantFor = (span: number): Variant => (span <= 4 ? 'compact' : span >= 8 ? 'expanded' : 'standard');

export interface ComponentProps {
  readonly variant?: Variant;
  readonly comp: WorkspaceComponent;
  readonly rows: readonly Row[];
  readonly caps: ProjectCapabilities;
  readonly selectedId: string | null;
  readonly onSelect: (recordId: string) => void;
  readonly onMove: (entity: string, id: string, operation: string, value: string) => void;
  readonly now: Date;
  /** The row the detail panel shows, found across the entity's rows. */
  readonly detailRow: Row | null;
  /** Every fetched entity's rows, for naming related records. */
  readonly related?: Readonly<Record<string, readonly Row[]>>;
}

// ── Formatting: one voice for money, time and dates across every surface ──

const MONEY = new Set(['amount', 'value']);
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
export const money = (n: number) => usd.format(n);
export const compactMoney = (n: number) => (Math.abs(n) >= 1000 ? `$${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}k` : money(n));
const asDate = (v: unknown) => { const d = new Date(String(v)); return Number.isNaN(d.getTime()) ? null : d; };
export const clock = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const dayStamp = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const label = (f: string) => f.replace(/Id$/, '').replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

function fmt(field: string, v: Row[string] | undefined, type: string | undefined, now: Date): string {
  if (v === null || v === undefined || v === '') return '—';
  if (MONEY.has(field)) return money(Number(v));
  if (type === 'date' || field === 'start' || field === 'due') {
    const d = asDate(v);
    if (!d) return String(v);
    return sameDay(d, now) ? `Today ${clock(d)}` : `${dayStamp(d)} · ${clock(d)}`;
  }
  return type === 'enum' ? String(v).replace(/^./, (c) => c.toUpperCase()) : String(v);
}

/** The display name of the record a reference field points at, or null when it cannot be named. */
function refName(caps: ProjectCapabilities, entity: string, field: string, v: Row[string] | undefined, related: ComponentProps['related']): string | null {
  const target = caps.entities[entity]?.relations[field];
  if (!target || v == null) return null;
  const hit = related?.[target]?.find((r) => r.id === v);
  return hit ? String(hit.name ?? hit.title ?? '') || null : null;
}

/** Columns worth showing: declared fields, references only when they can be named, ids never. */
function visibleFields(caps: ProjectCapabilities, entity: string, related: ComponentProps['related']): string[] {
  const cap = caps.entities[entity];
  if (!cap) return [];
  return Object.keys(cap.fields).filter((f) => f !== 'id' && (!f.endsWith('Id') || (cap.relations[f] && related?.[cap.relations[f]!])));
}

function Empty({ children }: { children: ReactNode }) { return <p className="aw-empty">{children}</p>; }
function Status({ value }: { value: unknown }) { return value == null ? null : <span className="aw-status" data-status={String(value)}>{label(String(value))}</span>; }

// ── Records ──

function Table({ comp, rows, caps, selectedId, onSelect, variant = 'standard', related, now }: ComponentProps) {
  const fields = caps.entities[comp.dataSource]?.fields ?? {};
  // A bare foreign key in an app's own naming (salon_id) is a UUID, not something to read: never a column.
  const shown = visibleFields(caps, comp.dataSource, related).filter((f) => !/_id$/.test(f));
  const asked = (comp.configuration.columns as string[] | undefined)?.filter((c) => c in fields) ?? shown.filter((f) => !f.endsWith('Id'));
  // Wider sections add the related record and the remaining declared fields after the ones asked for.
  const extra = variant === 'compact' ? [] : shown.filter((f) => !asked.includes(f) && (variant === 'expanded' || f.endsWith('Id')));
  const order = [...asked.slice(0, 1), ...extra.filter((f) => f.endsWith('Id')), ...asked.slice(1), ...extra.filter((f) => !f.endsWith('Id'))];
  const cols = order.slice(0, variant === 'compact' ? 2 : variant === 'standard' ? 4 : 6);
  if (rows.length === 0) return <Empty>Nothing matches.</Empty>;
  return (
    <table className="aw-table" data-variant={variant}>
      <thead><tr>{cols.map((c) => <th key={c} scope="col" data-num={MONEY.has(c) || undefined}>{label(c)}</th>)}</tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={String(r.id)} data-selected={selectedId === r.id || undefined} tabIndex={0} aria-selected={selectedId === r.id} onClick={() => onSelect(String(r.id))} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(String(r.id)); } }}>
            {cols.map((c) => (
              <td key={c} data-num={MONEY.has(c) || undefined}>
                {c.endsWith('Id') ? refName(caps, comp.dataSource, c, r[c], related) ?? '—' : c === 'status' || c === 'stage' ? <Status value={r[c]} /> : fmt(c, r[c], fields[c], now)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AppointmentList({ comp, rows, caps, selectedId, onSelect, variant = 'standard', related, now }: ComponentProps) {
  if (rows.length === 0) return <Empty>No appointments.</Empty>;
  const sorted = [...rows].sort((a, b) => String(a.start).localeCompare(String(b.start)));
  const openQuotes = related?.quote?.filter((q) => q.status === 'open') ?? [];
  return (
    <ol className="aw-agenda" data-variant={variant}>
      {sorted.map((r) => {
        const d = asDate(r.start);
        const who = refName(caps, comp.dataSource, 'customerId', r.customerId, related);
        const quote = variant === 'expanded' ? openQuotes.find((q) => q.customerId === r.customerId) : undefined;
        return (
          <li key={String(r.id)}>
            <button type="button" data-selected={selectedId === r.id || undefined} aria-pressed={selectedId === r.id} onClick={() => onSelect(String(r.id))}>
              <span className="aw-agenda__when">
                <b>{d ? clock(d).replace(/\s?[AP]M$/, '') : '—'}</b>
                <small>{d ? (sameDay(d, now) ? clock(d).slice(-2) : `${clock(d).slice(-2)} · ${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.getDate()}`) : ''}</small>
              </span>
              <span className="aw-agenda__what">
                <span className="aw-agenda__title">{String(r.title)}</span>
                {variant === 'compact' ? (who ? <span className="aw-agenda__meta">{who}</span> : null) : (
                  <span className="aw-agenda__meta">{[who, r.staff ? `with ${String(r.staff)}` : null].filter(Boolean).join(' · ')}</span>
                )}
                {quote ? <span className="aw-agenda__link">Open quote · {String(quote.title)} · <b>{money(Number(quote.amount))}</b></span> : null}
              </span>
              {variant === 'compact' ? null : <Status value={r.status} />}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

const DAY_SHIFT: Readonly<Record<string, number>> = { today: 0, tomorrow: 1, yesterday: -1 };

/** One day (today unless props.day says otherwise) as a horizontal timeline over working hours, with a week strip beneath. */
function Calendar(p: ComponentProps) {
  const { rows, selectedId, onSelect, now, variant = 'standard', comp, caps, related } = p;
  // The day the timeline shows: today unless the owner moved it ("show me tomorrow instead" sets configuration.day).
  const shift = comp.configuration.day === 'tomorrow' ? 1 : comp.configuration.day === 'yesterday' ? -1 : 0;
  const focus = new Date(now); focus.setDate(focus.getDate() + shift);
  const dayWord = shift === 1 ? 'Tomorrow' : shift === -1 ? 'Yesterday' : 'Today';
  const today = rows.filter((r) => { const d = asDate(r.start); return d && sameDay(d, focus); });
  if (variant === 'compact') return AppointmentList({ ...p, rows: today });
  const hours = today.map((r) => asDate(r.start)!.getHours());
  const from = Math.min(8, ...hours);
  const to = Math.max(18, ...hours.map((h) => h + 2));
  const pct = (d: Date) => ((d.getHours() + d.getMinutes() / 60 - from) / (to - from)) * 100;
  const sorted = [...today].sort((a, b) => String(a.start).localeCompare(String(b.start)));
  // Point-in-time events (the app records a start, not an end): close events take the next lane.
  const lanes: number[] = [];
  const placed = sorted.map((r) => {
    const x = pct(asDate(r.start)!);
    let lane = lanes.findIndex((end) => end <= x);
    if (lane === -1) { lane = lanes.length; lanes.push(0); }
    lanes[lane] = x + (variant === 'expanded' ? 16 : 22);
    return { r, x, lane };
  });
  const nowPct = shift === 0 ? pct(now) : -1; // the now line belongs on today only
  const { start } = weekBounds(focus);
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d; });
  return (
    <div className="aw-time" data-variant={variant}>
      <div className="aw-timeline" style={{ ['--lanes' as string]: Math.max(1, lanes.length) }} aria-label={`${dayWord}, ${today.length} appointments`}>
        <div className="aw-timeline__axis" aria-hidden="true">
          {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((h) => (
            <span key={h} style={{ left: `${((h - from) / (to - from)) * 100}%` }}>{h > 12 ? h - 12 : h}</span>
          ))}
        </div>
        {nowPct >= 0 && nowPct <= 100 ? <div className="aw-timeline__now" style={{ left: `${nowPct}%` }} aria-label={`Now, ${clock(now)}`}><span>{clock(now)}</span></div> : null}
        {placed.length === 0 ? <p className="aw-timeline__empty">Nothing scheduled {dayWord.toLowerCase()}.</p> : null}
        {placed.map(({ r, x, lane }) => {
          const d = asDate(r.start)!;
          const who = refName(caps, comp.dataSource, 'customerId', r.customerId, related);
          return (
            <button key={String(r.id)} type="button" className="aw-event" data-selected={selectedId === r.id || undefined} data-past={d < now || undefined} data-end={x > 72 || undefined} aria-pressed={selectedId === r.id}
              style={{ left: `${x}%`, top: `calc(var(--axis) + ${lane} * var(--lane))`, ['--lane-i' as string]: lane }} onClick={() => onSelect(String(r.id))}>
              <b>{clock(d)}</b>
              <span>{String(r.title)}</span>
              <small>{[who, variant === 'expanded' ? String(r.staff ?? '') : null].filter(Boolean).join(' · ') || String(r.staff ?? '')}</small>
            </button>
          );
        })}
      </div>
      <div className="aw-cal" role="grid" aria-label="This week">
        {days.map((d) => {
          const mine = rows.filter((r) => { const x = asDate(r.start); return x && sameDay(x, d); }).sort((a, b) => String(a.start).localeCompare(String(b.start)));
          const isToday = sameDay(d, now);
          return (
            <div key={d.toISOString()} className="aw-cal__day" role="gridcell" data-today={isToday || undefined} data-focus={(shift !== 0 && sameDay(d, focus)) || undefined} aria-label={`${d.toLocaleDateString('en-US', { weekday: 'long' })}, ${mine.length} appointments`}>
              <div className="aw-cal__head"><span>{d.toLocaleDateString('en-US', { weekday: 'short' })}</span><b>{d.getDate()}</b></div>
              {mine.map((r) => (
                <button key={String(r.id)} type="button" className="aw-cal__item" data-selected={selectedId === r.id || undefined} title={String(r.title)} onClick={() => onSelect(String(r.id))}>
                  <i>{clock(asDate(r.start)!)}</i><span>{String(r.title)}</span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Pipeline ──

function Kanban({ comp, rows, caps, selectedId, onSelect, onMove, variant = 'standard', related }: ComponentProps) {
  const groupBy = String(comp.configuration.groupBy ?? 'stage');
  const stages: readonly string[] = comp.dataSource === 'deal' ? DEAL_STAGES : [...new Set(rows.map((r) => String(r[groupBy])))];
  const canMove = comp.dataSource === 'deal' && caps.entities.deal?.operations.includes('moveStage');
  return (
    <div className="aw-board" data-variant={variant}>
      {stages.map((stage, i) => {
        const cards = rows.filter((r) => r[groupBy] === stage);
        const total = cards.reduce((a, r) => a + Number(r.value ?? 0), 0);
        if (variant === 'compact') return (<section key={stage} className="aw-board__col aw-board__col--total" aria-label={stage}><h4>{label(stage)} <span>{cards.length}</span></h4><b>{money(total)}</b></section>);
        return (
          <section key={stage} className="aw-board__col" aria-label={stage} data-stage={stage}>
            <h4><span>{label(stage)}</span><span className="aw-board__sum">{cards.length} · {money(total)}</span></h4>
            {cards.length === 0 ? <p className="aw-board__none">No deals</p> : null}
            <MotionConfig reducedMotion="user">{cards.map((r) => {
              const who = refName(caps, comp.dataSource, 'customerId', r.customerId, related);
              return (
                <motion.div key={String(r.id)} layoutId={`deal-${String(r.id)}`} layout="position" transition={{ type: 'spring', duration: 0.45, bounce: 0.1 }} className="aw-deal" data-selected={selectedId === r.id || undefined}>
                  <button type="button" className="aw-deal__main" aria-pressed={selectedId === r.id} onClick={() => onSelect(String(r.id))}>
                    <span className="aw-deal__title">{String(r.title)}</span>
                    <b>{money(Number(r.value ?? 0))}</b>
                    {who ? <small>{who}</small> : null}
                  </button>
                  {canMove ? (
                    <div className="aw-deal__move">
                      <button type="button" aria-label={`Move ${String(r.title)} back`} disabled={i === 0} title={i === 0 ? undefined : `Back to ${label(stages[i - 1]!)}`} onClick={() => onMove('deal', String(r.id), 'moveStage', stages[i - 1]!)}>←</button>
                      <button type="button" aria-label={`Move ${String(r.title)} forward`} disabled={i === stages.length - 1} title={i === stages.length - 1 ? undefined : `On to ${label(stages[i + 1]!)}`} onClick={() => onMove('deal', String(r.id), 'moveStage', stages[i + 1]!)}>→</button>
                    </div>
                  ) : null}
                </motion.div>
              );
            })}</MotionConfig>
          </section>
        );
      })}
    </div>
  );
}

function Metric({ comp, rows, variant = 'standard' }: ComponentProps) {
  const field = String(comp.configuration.field ?? '');
  const agg = comp.configuration.aggregate === 'sum' ? rows.reduce((a, r) => a + Number(r[field] ?? 0), 0) : rows.length;
  return <p className="aw-metric" data-variant={variant}>{comp.configuration.format === 'money' ? money(agg) : agg.toLocaleString('en-US')}</p>;
}

/** Value by stage as one proportional band: the stage's share of the pipeline is its width. */
function Chart({ comp, rows, variant = 'standard' }: ComponentProps) {
  const groupBy = String(comp.configuration.groupBy ?? 'stage');
  const field = String(comp.configuration.field ?? 'value');
  const keys = comp.dataSource === 'deal' ? [...DEAL_STAGES] : [...new Set(rows.map((r) => String(r[groupBy])))];
  if (rows.length === 0) return <Empty>No data.</Empty>;
  const parts = keys.map((k) => { const mine = rows.filter((r) => r[groupBy] === k); return { k, n: mine.length, v: mine.reduce((a, r) => a + Number(r[field] ?? 0), 0) }; });
  const total = parts.reduce((a, p) => a + p.v, 0) || 1;
  return (
    <figure className="aw-band" data-variant={variant} role="img" aria-label={`${label(field)} by ${groupBy}: ${parts.map((p) => `${label(p.k)} ${money(p.v)}`).join(', ')}`}>
      <div className="aw-band__bar" aria-hidden="true">
        {parts.map((p, i) => <span key={p.k} data-i={i} style={{ flexGrow: p.v, minWidth: p.v ? 4 : 0 }} />)}
      </div>
      <dl className="aw-band__legend" aria-hidden="true">
        {parts.map((p, i) => (
          <div key={p.k} data-i={i}>
            <dt>{label(p.k)}</dt>
            <dd><b>{compactMoney(p.v)}</b><small>{Math.round((p.v / total) * 100)}% · {p.n} {p.n === 1 ? 'deal' : 'deals'}</small></dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}

// ── Inspector ──

function Detail({ comp, caps, detailRow, related, onMove, now }: ComponentProps) {
  if (!detailRow) return <Empty>Select a record to see it here.</Empty>;
  const entity = comp.dataSource;
  const fields = caps.entities[entity]?.fields ?? {};
  const title = String(detailRow.title ?? detailRow.name ?? '');
  const rest = visibleFields(caps, entity, related).filter((f) => f !== 'title' && f !== 'name');
  const canMove = entity === 'deal' && caps.entities.deal?.operations.includes('moveStage');
  return (
    <div className="aw-inspect">
      <p className="aw-inspect__kind">{caps.entities[entity]?.label.replace(/s$/, '') ?? label(entity)}</p>
      <h2 className="aw-inspect__title">{title}</h2>
      <dl className="aw-detail">
        {rest.map((f) => (
          <div key={f}>
            <dt>{label(f)}</dt>
            <dd data-num={MONEY.has(f) || undefined}>{f.endsWith('Id') ? refName(caps, entity, f, detailRow[f], related) ?? '—' : fmt(f, detailRow[f], fields[f], now)}</dd>
          </div>
        ))}
      </dl>
      {canMove ? (
        <div className="aw-inspect__stages" role="group" aria-label="Stage">
          {DEAL_STAGES.map((s) => (
            <button key={s} type="button" aria-pressed={detailRow.stage === s} disabled={detailRow.stage === s} onClick={() => onMove('deal', String(detailRow.id), 'moveStage', s)}>{label(s)}</button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FilterPanel({ comp }: ComponentProps) {
  return comp.filters.length === 0 ? <Empty>No filters.</Empty> : (
    <ul className="aw-filters">{comp.filters.map((f, i) => <li key={i}>{f.kind === 'field' ? `${label(f.field)} ${f.op} ${String(f.value)}` : `has ${f.entity}`}</li>)}</ul>
  );
}

export const COMPONENT_RENDERERS: Readonly<Record<ComponentType, (p: ComponentProps) => ReactNode>> = {
  calendar: Calendar,
  'appointment-list': AppointmentList,
  'data-table': Table,
  kanban: Kanban,
  'metric-card': Metric,
  'detail-panel': Detail,
  'filter-panel': FilterPanel,
  chart: Chart,
};
