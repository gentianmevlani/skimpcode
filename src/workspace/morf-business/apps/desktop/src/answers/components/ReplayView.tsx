/**
 * Replay: the business's real last 12 months beside the same months with one rule changed. Two cash lines pull apart;
 * every job it touched opens the rows the replay moved or removed for it. Nothing here computes a figure the engine did not
 * carry, apart from the gap between the two lowest points. Rules that need a guess say so and show a range. "Start doing
 * this" is only drawn when the host passes onStart.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';

import type { CashPoint, RangePoint, ReplayChange, ReplayData } from '../../replay/types';
import { moneyExact, plural } from '../say';
import { useSpeakOnce } from '../../talk/morf-speaker';
import { Empty, Figure, Section, enter, shortDate } from './parts';
import './replay.css';

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (iso: string) => MONTH[Number(iso.slice(5, 7)) - 1] ?? iso;
/** "Mar 2026" from "2026-03". */
export const monthName = (iso: string) => `${short(iso)} ${iso.slice(0, 4)}`;
const signed = (v: number) => `${v > 0 ? '+' : ''}${moneyExact(v)}`;

export interface ReplayViewProps {
  readonly data: ReplayData;
  readonly run: boolean;
  readonly onAsk?: (question: string) => void;
  /** Called when the owner clicks "Start doing this". No button is drawn without it. Reject with an Error to show its message. */
  /**
   * "Start doing this". The host records the decision; before it does, it must call `approve(summary)`, which shows the summary
   * on the card with "Yes, start" and "Not now" and resolves only when the owner taps one. No button is drawn without it.
   */
  readonly onStart?: (data: ReplayData, approve: (summary: string) => Promise<boolean>) => Promise<void> | void;
}

const W = 600;
const H = 190;
const PAD = { l: 10, r: 10, t: 12, b: 24 };

function CashChart({ months, label, replayTitle }: { months: readonly CashPoint[]; label: string; replayTitle: string }) {
  const all = months.flatMap((m) => [m.real, m.replay, 0]);
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const span = hi - lo || 1;
  const x = (k: number) => PAD.l + (months.length < 2 ? 0 : (k / (months.length - 1)) * (W - PAD.l - PAD.r));
  const y = (v: number) => PAD.t + (1 - (v - lo) / span) * (H - PAD.t - PAD.b);
  const line = (pick: (m: CashPoint) => number) => months.map((m, k) => `${x(k).toFixed(1)},${y(pick(m)).toFixed(1)}`).join(' ');
  const step = months.length > 8 ? 2 : 1;
  return (
    <figure className="ma-replay__chart ma-enter" style={enter(3)}>
      <div className="ma-legend">
        <span><i className="ma-swatch" data-s="1" /> What happened</span>
        <span><i className="ma-swatch" data-s="3" /> {replayTitle}</span>
      </div>
      {/* The drawing stretches to the card's width; its words sit outside it so they are never stretched with it. */}
      <div className="ma-replay__plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} preserveAspectRatio="none">
          <line className="ma-replay__zero" x1={PAD.l} x2={W - PAD.r} y1={y(0)} y2={y(0)} vectorEffect="non-scaling-stroke" />
          <polyline className="ma-replay__line" data-line="real" points={line((m) => m.real)} vectorEffect="non-scaling-stroke" />
          <polyline className="ma-replay__line" data-line="replay" points={line((m) => m.replay)} vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="ma-replay__axis ma-replay__axis--zero" style={{ top: `${(y(0) / H) * 100}%` }} aria-hidden="true">$0</span>
        {months.map((m, k) => (k % step === 0 ? (
          <span key={m.month} className="ma-replay__axis ma-replay__axis--month" style={{ left: `${(x(k) / W) * 100}%` }} aria-hidden="true">{short(m.month)}</span>
        ) : null))}
      </div>
    </figure>
  );
}

function Half({ tone, title, lowest, net, run, i }: { tone: 'real' | 'replay'; title: string; lowest: { month: string; amount: number }; net: number; run: boolean; i: number }) {
  return (
    <div className="ma-replay__half ma-enter" style={enter(i)} data-half={tone}>
      <span className="ma-replay__halflabel"><i className="ma-swatch" data-s={tone === 'real' ? '1' : '3'} /> {title}</span>
      <span className="ma-replay__small">Lowest point, {monthName(lowest.month)}</span>
      <Figure value={lowest.amount} format={moneyExact} run={run} className="ma-replay__big" />
      <span className="ma-replay__small">Net over 12 months</span>
      <Figure value={net} format={moneyExact} run={run} className="ma-replay__mid" />
    </div>
  );
}

function JobRows({ rows }: { rows: readonly ReplayChange[] }) {
  if (!rows.length) return <p className="ma-replay__none">No rows were changed for this job.</p>;
  return (
    <ul className="ma-replay__rows">
      {rows.map((r) => (
        <li key={`${r.entity}:${r.id}`}>
          <span className="ma-replay__rowlabel">{r.label}</span>
          <span className="ma-replay__rowdate">{r.date ? shortDate(r.date.slice(0, 10)) : ''}</span>
          <span className="ma-replay__rowamt" data-neg={r.amount !== null && r.amount < 0 ? '' : undefined}>{r.amount === null ? '' : signed(r.amount)}</span>
        </li>
      ))}
    </ul>
  );
}

interface JobLine { readonly id: string; readonly name: string; readonly sub: string; readonly right: string; readonly neg: boolean }

/** "1 in 10" when the share is close to a whole fraction, else a percent. */
export function loseText(lose: number): string {
  if (lose <= 0) return 'None';
  const n = 1 / lose;
  if (Math.abs(n - Math.round(n)) < 0.05 && Math.round(n) >= 2) return `1 in ${Math.round(n)}`;
  return `${Math.round(lose * 100)}%`;
}

/** The dropped jobs, or (deposits) the jobs the changes belong to, named from a projects row or the first label. */
function jobLines(data: ReplayData): JobLine[] {
  if (data.dropped.length) {
    return data.dropped.map((j) => ({ id: j.id, name: j.name, sub: j.jobNumber, right: `${j.margin < 0 ? 'Lost ' : 'Made '}${moneyExact(Math.abs(j.margin))}`, neg: j.margin < 0 }));
  }
  const ids: string[] = [];
  for (const c of data.changes) if (c.projectId && !ids.includes(c.projectId)) ids.push(c.projectId);
  return ids.map((id) => {
    const rows = data.changes.filter((c) => c.projectId === id);
    const name = (rows.find((c) => c.entity === 'projects') ?? rows[0])?.label ?? 'Job';
    const n = rows.filter((c) => c.entity !== 'projects').length;
    return { id, name, sub: '', right: n ? plural(n, 'row') : '', neg: false };
  });
}

function RangeSlider({ range, index, onIndex, label }: { range: readonly RangePoint[]; index: number; onIndex: (k: number) => void; label: string }) {
  const id = useId();
  const lows = range.map((p) => p.lowest.amount);
  const at = range[index]!;
  return (
    <div className="ma-replay__range ma-enter" style={enter(3)}>
      <label htmlFor={id} className="ma-replay__rangelabel">{label} <b>{loseText(at.lose)}</b></label>
      <input id={id} type="range" min={0} max={range.length - 1} step={1} value={index} aria-valuetext={loseText(at.lose)} onChange={(e) => onIndex(Number(e.target.value))} />
      <p className="ma-replay__rangetext">Between <b>{moneyExact(Math.min(...lows))}</b> and <b>{moneyExact(Math.max(...lows))}</b> at the lowest point, depending on the guess.</p>
    </div>
  );
}

type Start = { s: 'idle' } | { s: 'waiting' } | { s: 'asking'; summary: string } | { s: 'done' } | { s: 'error'; message: string };
type OnStart = NonNullable<ReplayViewProps['onStart']>;
const FOLLOWING = "SkimpCode is following this. You'll see how it goes on the weekly card.";

function StartButton({ data, onStart }: { data: ReplayData; onStart: OnStart }) {
  const mount = useId();
  const [st, setSt] = useState<Start>({ s: 'idle' });
  const answer = useRef<((yes: boolean) => void) | null>(null);
  const declined = useRef(false);
  const approve = (summary: string) => new Promise<boolean>((resolve) => {
    answer.current = resolve;
    setSt({ s: 'asking', summary });
  });
  // The card going away while the OK is being asked is a no: the flow waiting on it is released, nothing is started.
  useEffect(() => () => { const r = answer.current; answer.current = null; r?.(false); }, []);
  const reply = (yes: boolean) => {
    const r = answer.current;
    answer.current = null;
    if (!yes) declined.current = true;
    setSt({ s: 'waiting' });
    r?.(yes);
  };
  const go = async () => {
    declined.current = false;
    setSt({ s: 'waiting' });
    try {
      await onStart(data, approve);
      setSt({ s: 'done' });
    } catch (e) {
      console.warn('Starting the replay failed', e);
      // The host's own words for a "no"; anything else (a store error) is never shown as it came.
      setSt({ s: 'error', message: declined.current && e instanceof Error && e.message ? e.message : 'Something went wrong. Nothing was started.' });
    }
  };
  // Said when the owner is asked to approve (the summary), and when he has started it: both follow a tap, never a re-render.
  const asking = st.s === 'asking' ? st.summary : null;
  useSpeakOnce(asking, `replay-approve:${mount}`);
  useSpeakOnce(st.s === 'done' ? FOLLOWING : null, `replay-following:${mount}`);
  if (st.s === 'done') return <p className="ma-replay__following ma-enter" style={enter(6)} role="status">{FOLLOWING}</p>;
  if (st.s === 'asking') {
    return (
      <div className="ma-replay__start ma-enter" style={enter(6)} role="group" aria-label="Start doing this?">
        <p className="ma-replay__ask">{st.summary}</p>
        <button type="button" className="ma-replay__startbtn" onClick={() => reply(true)}>Yes, start</button>
        <button type="button" className="ma-replay__notnow" onClick={() => reply(false)}>Not now</button>
      </div>
    );
  }
  return (
    <div className="ma-replay__start ma-enter" style={enter(6)}>
      <button type="button" className="ma-replay__startbtn" disabled={st.s === 'waiting'} onClick={() => { void go(); }}>
        {st.s === 'waiting' ? 'Waiting for your OK…' : data.exact ? 'Start doing this' : 'Try this from now on'}
      </button>
      {st.s === 'error' ? <p className="ma-replay__error" role="alert">{st.message}</p> : null}
    </div>
  );
}

function Job({ job, rows }: { job: JobLine; rows: readonly ReplayChange[] }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <li className="ma-replay__job" data-open={open ? '' : undefined}>
      <button type="button" className="ma-replay__jobhit" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((v) => !v)}>
        <ChevronRight size={14} aria-hidden className="ma-replay__chev" />
        <span className="ma-replay__jobname">{job.name}{job.sub ? <small>{job.sub}</small> : null}</span>
        <span className="ma-replay__margin" data-neg={job.neg ? '' : undefined}>{job.right}</span>
      </button>
      <div id={panel} hidden={!open}>{open ? <JobRows rows={rows} /> : null}</div>
    </li>
  );
}

/** The guess a rule's range is centred on: lost sales or jobs, no-shows, a closed day's lost sales. */
function guessOf(rule: ReplayData['rule']): number | null {
  if (rule.id === 'raise_prices' || rule.id === 'close_slow_day') return rule.lose;
  if (rule.id === 'no_show_deposits') return rule.noShows ?? null;
  return null;
}

export function ReplayView({ data, run, onStart }: ReplayViewProps) {
  const isDrop = data.rule.id === 'drop_worst_jobs' || data.rule.id === 'drop_slow_items' || data.rule.id === 'close_slow_day';
  const range = data.range && data.range.length ? data.range : null;
  const rule = data.rule;
  const noun = data.noun ?? { one: 'job', many: 'jobs' };
  const guess = guessOf(rule);
  // A no-show guess the records set is not on the rule: the middle of the range is.
  const found = range && guess !== null ? range.findIndex((p) => Math.abs(p.lose - guess) < 1e-9) : -1;
  const startIndex = range ? (found >= 0 ? found : Math.floor((range.length - 1) / 2)) : 0;
  const [pick, setPick] = useState<number | null>(null);
  const index = range ? Math.min(pick ?? startIndex, range.length - 1) : 0;
  if (isDrop ? !data.dropped.length : !data.changes.length) {
    return <Empty>{data.basis?.kind === 'sales' && !data.basis.records ? 'There are no sales in the last 12 months to replay yet.'
      : rule.id === 'close_slow_day' ? data.assumptions[data.assumptions.length - 1] ?? 'There is no slowest day to close yet.'
        : isDrop ? 'Not enough finished work to replay yet.'
        : `No ${noun.many} would have changed, so there is nothing to replay yet.`}</Empty>;
  }
  const jobs = jobLines(data);
  // The basis is its own line above; the list holds what the numbers assume.
  const assumptions = data.basis ? data.assumptions.filter((a) => a !== data.basis!.text) : data.assumptions;
  const replayTitle = isDrop ? 'Without them' : 'With the change';
  const point = range && !data.exact ? range[index]! : null;
  const lowest = point ? point.lowest : data.lowest.replay;
  const net = point ? point.net : data.totals.replay.net;
  const gap = lowest.amount - data.lowest.real.amount;
  const chartLabel = `Cash over the last ${data.months.length} months. What happened: lowest ${moneyExact(data.lowest.real.amount)} in ${monthName(data.lowest.real.month)}. ${replayTitle}: lowest ${moneyExact(lowest.amount)} in ${monthName(lowest.month)}.`;
  const listTitle = rule.id === 'close_slow_day' ? `The ${data.dropped.length === 1 ? 'day' : 'days'} closed`
    : isDrop ? `The ${data.dropped.length === 1 ? noun.one : `${data.dropped.length} ${noun.many}`} taken out`
      : rule.id === 'deposits' ? `${noun.many[0]!.toUpperCase()}${noun.many.slice(1)} that would have paid a deposit`
        : rule.id === 'no_show_deposits' ? 'Deposits kept, month by month'
          : data.basis?.kind === 'sales' ? 'What changes, item by item'
            : `The ${plural(data.dropped.length, 'job')} you'd lose`;
  const exactText = rule.id === 'deposits' ? 'Exact: only moves money between rows' : 'Exact: only removes rows';
  return (
    <div className="ma-replay">
      <header className="ma-replay__head ma-enter" style={enter(1)}>
        <h3 className="ma-replay__title">{data.title}</h3>
        {data.exact ? <span className="ma-replay__exact">{exactText}</span> : <span className="ma-replay__guess">Guess</span>}
      </header>
      {data.basis ? <p className="ma-replay__basis ma-enter" style={enter(1)}>{data.basis.text}</p> : null}
      {!data.exact && assumptions.length ? (
        <ul className="ma-replay__assume ma-replay__assume--guess ma-enter" style={enter(1)}>
          {assumptions.map((a) => <li key={a}>{a}</li>)}
        </ul>
      ) : null}
      <div className="ma-replay__halves">
        <Half tone="real" title="What happened" lowest={data.lowest.real} net={data.totals.real.net} run={run} i={2} />
        <Half tone="replay" title={replayTitle} lowest={lowest} net={net} run={run} i={2} />
      </div>
      <p className="ma-replay__gap ma-enter" style={enter(3)} data-good={gap > 0 ? '' : undefined}>
        {gap > 0 ? <><b>{signed(gap)}</b> at the lowest point</> : 'No change at the lowest point'}
      </p>
      {range && !data.exact ? <RangeSlider range={range} index={index} onIndex={setPick} label={data.rangeLabel ?? "Jobs you'd lose"} /> : null}
      {rule.id === 'raise_prices' ? (
        <p className="ma-replay__note ma-enter" style={enter(3)}>
          {data.basis?.kind === 'sales' ? `Money in is up ${rule.percent}% on ${rule.item ? `every ${rule.item} sale` : 'every sale'} you keep.` : `Money in is up ${rule.percent}% on every pay app you still bill.`}
        </p>
      ) : null}
      <CashChart months={data.months} label={chartLabel} replayTitle={replayTitle} />
      {jobs.length ? (
        <Section title={listTitle} aside="Open one to see its rows" i={4}>
          <ul className="ma-replay__jobs">
            {jobs.map((j) => <Job key={j.id} job={j} rows={data.changes.filter((c) => c.projectId === j.id)} />)}
          </ul>
        </Section>
      ) : null}
      {data.exact && assumptions.length ? (
        <ul className="ma-replay__assume ma-enter" style={enter(5)}>
          {assumptions.map((a) => <li key={a}>{a}</li>)}
        </ul>
      ) : null}
      {onStart ? <StartButton data={data} onStart={onStart} /> : null}
    </div>
  );
}
