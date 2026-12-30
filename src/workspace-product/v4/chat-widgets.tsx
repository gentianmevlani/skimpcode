/* Chat widgets: small, trusted UI the agent places right in the conversation.
 *
 * Same rule as Morf's adaptive registry and SkimpCode's SurfaceWidgets: the model only names a widget type and hands
 * it plain data; one of the audited renderers below draws it. No HTML, no scripts, no fetches from model output.
 * Unknown types render a quiet notice. While the reply is still streaming, an incomplete block shows a
 * shimmering placeholder that resolves into the widget the moment its JSON closes.
 *
 * Agents write:
 *   ```widget
 *   {"type":"metric","title":"Build health","items":[{"label":"Tests","value":"142","delta":"+12","trend":[3,5,4,8]}]}
 *   ```
 */
import { ArrowUp, ChevronLeft } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { offeredYes } from '../../../shared/next-suggestion';
import { DataView, Dial, type ChartKind } from './chat-charts';
import { formatFor, type ChartData, type TableData } from './chat-data';
import { errText, type V4Ctx } from './model';
import { islxDesktop } from './desktop';
import { Spark, type Tone as ChartTone } from './home/charts';
import { CopyButton, Icon } from './ui';

export const WIDGET_FENCES = new Set(['widget', 'islx-widget', 'ui-widget']);

type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';
type Json = Record<string, unknown>;

const EASE = [0.2, 0.9, 0.25, 1] as const;

const str = (v: unknown, max = 160): string => (v == null ? '' : String(v)).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const arr = (v: unknown, max = 60): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const tone = (v: unknown): Tone => (['ok', 'warn', 'bad', 'info', 'neutral'].includes(String(v)) ? (String(v) as Tone) : 'neutral');

/* ---------------- parsing ---------------- */

export type ParsedWidget = { readonly state: 'ready'; readonly spec: Json } | { readonly state: 'pending'; readonly type: string | null } | { readonly state: 'error'; readonly raw: string };

export function parseWidget(raw: string, streaming: boolean): ParsedWidget {
  const text = raw.trim();
  const tryParse = (s: string): Json | null => {
    try {
      const v = JSON.parse(s) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;
    } catch {
      return null;
    }
  };
  const spec = tryParse(text) ?? (streaming ? null : tryParse(text.replace(/,\s*([}\]])/g, '$1')));
  if (spec && typeof spec.type === 'string') return { state: 'ready', spec };
  if (streaming) return { state: 'pending', type: /"type"\s*:\s*"([\w-]+)"/.exec(text)?.[1] ?? null };
  return { state: 'error', raw: text };
}

/** Split reply text into prose and fenced blocks; an unclosed trailing fence (still streaming) is marked open. */
export function splitFences(text: string): { readonly kind: 'text' | 'code'; readonly lang: string; readonly body: string; readonly open: boolean }[] {
  const out: { kind: 'text' | 'code'; lang: string; body: string; open: boolean }[] = [];
  const re = /```([\w-]*)[^\n]*\n?/g;
  let at = 0;
  let inside: { lang: string; start: number } | null = null;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!inside) {
      out.push({ kind: 'text', lang: '', body: text.slice(at, m.index), open: false });
      inside = { lang: m[1]!.toLowerCase(), start: m.index + m[0].length };
    } else {
      out.push({ kind: 'code', lang: inside.lang, body: text.slice(inside.start, m.index), open: false });
      inside = null;
    }
    at = m.index + m[0].length;
  }
  if (inside) out.push({ kind: 'code', lang: inside.lang, body: text.slice(inside.start), open: true });
  else out.push({ kind: 'text', lang: '', body: text.slice(at), open: false });
  return out.filter((b) => b.kind === 'code' || b.body.trim());
}

/* ---------------- shell ---------------- */

const LABEL: Readonly<Record<string, string>> = {
  metric: 'Metrics',
  chart: 'Chart',
  table: 'Table',
  kanban: 'Board',
  checklist: 'Checklist',
  steps: 'Progress',
  agenda: 'Agenda',
  compare: 'Compare',
  choices: 'Choose',
  callout: 'Note',
  kv: 'Details',
  commands: 'Run these',
  diff: 'Change',
  files: 'Files',
  assurance: 'Repository assurance',
  changes: 'Changes',
  economics: 'Execution economics',
  receipt: 'Receipt',
};

type Env = {
  readonly ctx: V4Ctx;
  readonly openFile?: (p: string) => void;
  readonly showChanges?: () => void;
  /** The chat this reply is in, so an answer goes there and not to whichever chat is in front. */
  readonly conversationId?: string;
  /** What the user said next, once they have: the question is then settled. */
  readonly reply?: string;
  /** Bold, code and file links inside a table cell. */
  readonly inline?: (s: string) => ReactNode;
};

/** Types that draw their own header, because it holds their view switch. */
const OWN_HEAD = new Set(['chart', 'table']);

export function ChatWidget({ raw, streaming, ...env }: Env & { readonly raw: string; readonly streaming: boolean }) {
  const parsed = useMemo(() => parseWidget(raw, streaming), [raw, streaming]);
  if (parsed.state === 'pending') {
    return (
      <div className="cw cw-pending" aria-busy="true">
        <div className="cw-head">
          <span className="cw-kind">{parsed.type ? (LABEL[parsed.type] ?? parsed.type) : 'Widget'}</span>
          <span className="cw-shimmer">Building…</span>
        </div>
        <div className="cw-skel" data-kind={parsed.type ?? undefined} aria-hidden="true">
          {[42, 70, 54, 88, 63, 96, 76].map((h, i) => <i key={i} style={{ '--h': `${h}%`, '--i': i } as CSSProperties} />)}
        </div>
      </div>
    );
  }
  if (parsed.state === 'error') return <WidgetError raw={parsed.raw} />;
  const spec = parsed.spec;
  const type = String(spec.type);
  const body = renderBody(type, spec, env);
  if (body === undefined) {
    return (
      <div className="cw">
        <div className="cw-head">
          <span className="cw-kind">Widget</span>
        </div>
        <p className="cw-muted">“{str(type, 40)}” isn’t a widget this workspace can show.</p>
      </div>
    );
  }
  const title = str(spec.title, 90);
  return (
    <motion.div className="cw" data-widget={type} initial={{ opacity: 0, y: 6, scale: 0.985 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.32, ease: EASE }}>
      {/* The title says what this is; the kind only stands in when there is none. */}
      {OWN_HEAD.has(type) || (type === 'choices' && !title) ? null : (
        <div className="cw-head">
          <span className="cw-title">{title || (LABEL[type] ?? type)}</span>
          {spec.caption ? <span className="cw-caption">{str(spec.caption, 80)}</span> : null}
        </div>
      )}
      {body}
    </motion.div>
  );
}

function WidgetError({ raw }: { readonly raw: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="cw cw-error">
      <div className="cw-head">
        <span className="cw-kind">Widget</span>
        <span className="cw-muted">Couldn’t read this widget’s data.</span>
        <button type="button" className="cw-link" onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide' : 'Show'} data
        </button>
      </div>
      {open ? <pre className="cw-raw">{raw.slice(0, 4000)}</pre> : null}
    </div>
  );
}

function renderBody(type: string, s: Json, env: Env): ReactNode | undefined {
  switch (type) {
    case 'metric':
      return <Metrics s={s} />;
    case 'chart':
      return <Chart s={s} />;
    case 'table':
      return <Table s={s} inline={env.inline} />;
    case 'kanban':
      return <Kanban s={s} />;
    case 'checklist':
      return <Checklist s={s} />;
    case 'steps':
      return <Steps s={s} />;
    case 'agenda':
      return <Agenda s={s} />;
    case 'compare':
      return <Compare s={s} />;
    case 'choices':
      return <Choices s={s} env={env} />;
    case 'callout':
      return <Callout s={s} />;
    case 'kv':
      return <Kv s={s} />;
    case 'commands':
      return <Commands s={s} env={env} />;
    case 'diff':
      return <Diff s={s} openFile={env.openFile} />;
    case 'files':
      return <Files s={s} openFile={env.openFile} />;
    case 'assurance':
      return <LiveAssurance ctx={env.ctx} />;
    case 'changes':
      return <LiveChanges ctx={env.ctx} openFile={env.openFile} showChanges={env.showChanges} />;
    case 'economics':
      return <LiveEconomics ctx={env.ctx} />;
    case 'receipt':
      return <LiveReceipt ctx={env.ctx} />;
    default:
      return undefined;
  }
}

/* ---------------- data widgets (model supplies rows) ---------------- */

const TREND: Readonly<Record<Tone, ChartTone>> = { ok: 'up', bad: 'down', warn: 'warn', info: 'c1', neutral: 'c1' };

function Metrics({ s }: { readonly s: Json }) {
  const items = arr(s.items, 6).map(obj);
  return (
    <div className="cw-metrics" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(items.length, 1), 3)}, minmax(0,1fr))` }}>
      {items.map((it, i) => {
        const delta = str(it.delta, 16);
        const t: Tone = it.tone ? tone(it.tone) : delta.startsWith('-') || delta.startsWith('−') ? 'bad' : delta ? 'ok' : 'neutral';
        return (
          <motion.div key={i} className="cw-metric" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, delay: 0.05 * i, ease: EASE }}>
            <span className="cw-metric-label">{str(it.label, 40)}</span>
            <span className="cw-metric-value">{str(it.value, 24)}</span>
            <span className="cw-metric-foot">
              {delta ? <span className={`cw-delta t-${t}`}>{delta}</span> : null}
              {it.hint ? <span className="cw-muted">{str(it.hint, 40)}</span> : null}
            </span>
            <Spark values={arr(it.trend, 40).map(num).filter((n): n is number => n !== null)} tone={TREND[t]} />
          </motion.div>
        );
      })}
    </div>
  );
}

const CHART_KINDS = new Set(['bar', 'stacked', 'line', 'area', 'hbar', 'donut', 'heatmap']);
const MAX_POINTS = 60;

function Chart({ s }: { readonly s: Json }) {
  const unit = str(s.unit, 12).trim();
  const format = formatFor(unit);
  const title = str(s.title, 90);
  if (s.kind === 'gauge') {
    const value = num(s.value) ?? 0;
    return (
      <>
        <div className="cw-head"><span className="cw-title">{title || 'Gauge'}</span>{s.caption ? <span className="cw-caption">{str(s.caption, 80)}</span> : null}</div>
        <Dial value={value} max={num(s.max) ?? 100} text={format(value)} note={str(s.note, 40) || undefined} />
      </>
    );
  }
  const all = (Array.isArray(s.series) ? s.series : [{ values: s.values }]).map(obj);
  const series = all.slice(0, 6).map((x) => ({ name: str(x.name, 40), values: arr(x.values, MAX_POINTS).map(num) }));
  const count = Math.max(arr(s.labels, MAX_POINTS).length, ...series.map((x) => x.values.length));
  const given = Math.max(arr(s.labels, Infinity).length, ...all.map((x) => arr(x.values, Infinity).length));
  if (!series.some((x) => x.values.some((v) => v !== null))) return <p className="cw-muted">This chart came without any figures.</p>;
  const goal = obj(s.goal);
  const goalAt = num(goal.value);
  const chart: ChartData = {
    labels: Array.from({ length: count }, (_, i) => str(arr(s.labels, MAX_POINTS)[i] ?? i + 1, 48)),
    series: series.map((x) => ({ name: x.name, values: Array.from({ length: count }, (_, i) => x.values[i] ?? null) })),
    format,
    goal: goalAt === null ? undefined : { label: str(goal.label, 24) || 'Target', value: goalAt },
  };
  // Never drop data silently.
  const cut = [given > MAX_POINTS ? `first ${MAX_POINTS} of ${given} points` : '', all.length > 6 ? `first 6 of ${all.length} series` : ''].filter(Boolean).join(', ');
  const kind = (CHART_KINDS.has(String(s.kind)) ? s.kind : 'bar') as ChartKind;
  // Parts of a whole are one series, none below zero.
  const whole = series.length === 1 && series[0]!.values.every((v) => (v ?? 0) >= 0);
  return <DataView title={title} caption={[str(s.caption, 80), cut].filter(Boolean).join(' · ')} chart={chart} kind={kind === 'donut' && !whole ? 'bar' : kind} />;
}

const MAX_ROWS = 200;

function Table({ s, inline }: { readonly s: Json; readonly inline?: (t: string) => ReactNode }) {
  const rows = arr(s.rows, MAX_ROWS).map((r) => arr(r, 12).map((c) => str(c, 600)));
  const width = Math.max(1, arr(s.columns, 12).length, ...rows.map((r) => r.length));
  const table: TableData = useMemo(() => ({
    columns: Array.from({ length: width }, (_, i) => str(arr(s.columns, 12)[i], 60)),
    rows: rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rows and width come from s
  }), [s]);
  const total = arr(s.rows, Infinity).length;
  return <DataView title={str(s.title, 90)} caption={[str(s.caption, 80), total > MAX_ROWS ? `first ${MAX_ROWS} of ${total} rows` : ''].filter(Boolean).join(' · ')} table={table} inline={inline} />;
}

/** A plain markdown table in a reply gets the same treatment, so agents need no protocol for it. */
export function ChatTable({ table, live, inline }: { readonly table: TableData; readonly live: boolean; readonly inline: (t: string) => ReactNode }) {
  return <div className="cw cw-table-md" data-widget="table"><DataView table={table} live={live} inline={inline} /></div>;
}

function Kanban({ s }: { readonly s: Json }) {
  const cols = arr(s.columns, 5).map(obj);
  return (
    <div className="cw-kanban" style={{ gridTemplateColumns: `repeat(${Math.max(cols.length, 1)}, minmax(120px,1fr))` }}>
      {cols.map((c, i) => {
        const cards = arr(c.cards, 12).map((x) => (typeof x === 'string' ? { title: x } : obj(x)));
        return (
          <div key={i} className="cw-kcol">
            <div className="cw-kcol-head">
              <span>{str(c.title, 30)}</span>
              <span className="cw-muted">{cards.length}</span>
            </div>
            {cards.map((k, j) => (
              <motion.div key={j} className={`cw-kcard t-${tone(k.tone)}`} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, delay: 0.03 * (i + j), ease: EASE }}>
                <b>{str(k.title, 80)}</b>
                {k.meta ? <small>{str(k.meta, 60)}</small> : null}
              </motion.div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Checklist({ s }: { readonly s: Json }) {
  const items = arr(s.items, 20).map((x) => (typeof x === 'string' ? { text: x, done: false } : obj(x)));
  const [done, setDone] = useState<boolean[]>(() => items.map((x) => x.done === true));
  const count = done.filter(Boolean).length;
  return (
    <div className="cw-check">
      <div className="cw-progress">
        <motion.i initial={false} animate={{ width: `${items.length ? (count / items.length) * 100 : 0}%` }} transition={{ duration: 0.35, ease: EASE }} />
      </div>
      {items.map((it, i) => (
        <button key={i} type="button" className={`cw-check-row ${done[i] ? 'is-done' : ''}`} onClick={() => setDone((d) => d.map((v, j) => (j === i ? !v : v)))}>
          <span className="cw-box">{done[i] ? <Icon name="check" /> : null}</span>
          <span>{str(it.text, 120)}</span>
        </button>
      ))}
      <span className="cw-muted cw-count">
        {count} of {items.length} done
      </span>
    </div>
  );
}

function Steps({ s }: { readonly s: Json }) {
  const steps = arr(s.steps, 12).map(obj);
  return (
    <ol className="cw-steps">
      {steps.map((st, i) => {
        const status = ['done', 'active', 'todo', 'failed'].includes(String(st.status)) ? String(st.status) : 'todo';
        return (
          <li key={i} className={`is-${status}`}>
            <span className="cw-step-dot">{status === 'done' ? <Icon name="check" /> : status === 'failed' ? <Icon name="x" /> : null}</span>
            <span className="cw-step-text">
              <b>{str(st.label, 80)}</b>
              {st.detail ? <small>{str(st.detail, 120)}</small> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Agenda({ s }: { readonly s: Json }) {
  const events = arr(s.events, 16).map(obj);
  return (
    <div className="cw-agenda">
      {events.map((e, i) => (
        <div key={i} className={`cw-event t-${tone(e.tone)}`}>
          <span className="cw-event-time">{str(e.time, 16)}</span>
          <span className="cw-event-bar" />
          <span className="cw-event-text">
            <b>{str(e.title, 80)}</b>
            {e.meta ? <small>{str(e.meta, 80)}</small> : null}
          </span>
        </div>
      ))}
    </div>
  );
}

function Compare({ s }: { readonly s: Json }) {
  const opts = arr(s.options, 3).map(obj);
  return (
    <div className="cw-compare" style={{ gridTemplateColumns: `repeat(${Math.max(opts.length, 1)}, minmax(0,1fr))` }}>
      {opts.map((o, i) => (
        <div key={i} className={`cw-opt ${o.pick ? 'is-pick' : ''}`}>
          <div className="cw-opt-head">
            <b>{str(o.title, 50)}</b>
            {o.pick ? <span className="cw-pill t-ok">Recommended</span> : null}
          </div>
          {arr(o.pros, 6).map((p, j) => (
            <span key={`p${j}`} className="cw-pro">
              <Icon name="check" />
              {str(p, 90)}
            </span>
          ))}
          {arr(o.cons, 6).map((c, j) => (
            <span key={`c${j}`} className="cw-con">
              <Icon name="x" />
              {str(c, 90)}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

interface Question {
  readonly question: string;
  readonly options: readonly { readonly label: string; readonly detail: string; readonly pick: boolean }[];
  readonly multi: boolean;
}

const readQuestion = (q: Json): Question => {
  const multi = q.multi === true;
  const options = arr(q.options, 12)
    .map((o) => (typeof o === 'string' ? { label: str(o, 80), detail: '', pick: false } : { label: str(obj(o).label, 80), detail: str(obj(o).detail, 180), pick: obj(o).pick === true }))
    .filter((o, i, all) => o.label && all.findIndex((x) => x.label === o.label) === i);
  // One answer is always the recommended one, and it comes first. Agents are told to write theirs first (WIDGET_PROTOCOL),
  // so when none is marked it is that one.
  const best = Math.max(0, options.findIndex((o) => o.pick));
  return {
    question: str(q.question, 240),
    multi,
    options: multi || options.length < 2 ? options
      : [{ ...options[best]!, pick: true }, ...options.filter((_, i) => i !== best).map((o) => ({ ...o, pick: false }))],
  };
};

/**
 * Agents are told to ask with a choices widget, and sometimes end on "Want me to …?" in plain text anyway. The two answers
 * to such an offer are known, and yes is what the agent proposes. Any other question gets no made-up answers.
 */
export function offerChoices(text: string): string | null {
  const last = splitFences(text).at(-1);
  if (last?.kind !== 'text' || /"type"\s*:\s*"choices"/.test(text)) return null;
  const yes = offeredYes(last.body);
  // A label holds 80 characters, and the label is what gets sent.
  return yes && JSON.stringify({ type: 'choices', options: [{ label: yes.length > 80 ? 'Yes, go ahead.' : yes, pick: true }, { label: 'No, leave it.' }] });
}

/** One question goes back as its answer alone; several go back as a line each, so the agent can tell them apart. */
export const answerPrompt = (questions: readonly Question[], answers: readonly (readonly string[])[]): string =>
  questions.length === 1 ? answers[0]!.join(', ') : questions.map((q, i) => `${q.question || `Question ${i + 1}`} ${answers[i]!.join(', ')}`).join('\n');

/**
 * Questions the user answers with a click, a number key, or their own words. A single question with one pick sends at
 * once; anything else waits for Send. Once the user has replied, it settles into what they said.
 */
function Choices({ s, env }: { readonly s: Json; readonly env: Env }) {
  const questions = useMemo(() => {
    const many = arr(s.questions, 6).map(obj).map(readQuestion).filter((q) => q.options.length);
    return many.length ? many : [readQuestion(s)];
  }, [s]);
  const [answers, setAnswers] = useState<readonly (readonly string[])[]>(() => questions.map(() => []));
  const [own, setOwn] = useState('');
  const [at, setAt] = useState(0);
  const [sent, setSent] = useState(false);
  const q = questions[at]!;
  const mine = answers[at]!;
  const last = at === questions.length - 1;
  const quick = questions.length === 1 && !q.multi;

  const send = (all: readonly (readonly string[])[]) => {
    if (sent || all.some((a) => !a.length)) return;
    setAnswers(all);
    setSent(true);
    void env.ctx.client.sendMessage({ prompt: answerPrompt(questions, all), conversationId: env.conversationId }).catch((err) => {
      setSent(false);
      env.ctx.toast(errText(err));
    });
  };
  const put = (value: readonly string[]) => answers.map((a, i) => (i === at ? value : a));
  /** What this question answers with, own words included. */
  const full = (): readonly (readonly string[])[] => {
    const typed = own.trim();
    return typed ? put(q.multi ? [...mine.filter((x) => x !== typed), typed] : [typed]) : answers;
  };
  const go = (to: number, all = answers) => { setAnswers(all); setOwn(''); setAt(to); };
  const next = (all = full()) => { if (!all[at]!.length) return; if (last) send(all); else go(at + 1, all); };
  const pick = (label: string) => {
    if (sent) return;
    if (q.multi) setAnswers(put(mine.includes(label) ? mine.filter((x) => x !== label) : [...mine, label]));
    else if (quick) send([[label]]);
    else { const all = put([label]); if (last) setAnswers(all); else go(at + 1, all); }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as Element).closest('input') || e.metaKey || e.ctrlKey || e.altKey) return;
    const o = /^[1-9]$/.test(e.key) ? q.options[Number(e.key) - 1] : undefined;
    if (o) { e.preventDefault(); pick(o.label); }
  };

  if (env.reply !== undefined) {
    const lines = env.reply.split('\n');
    const said = questions.map((x) => (questions.length === 1 ? env.reply! : lines.find((l) => x.question && l.startsWith(`${x.question} `))?.slice(x.question.length + 1)));
    if (!said.some(Boolean)) return <p className="cw-muted">{questions.map((x) => x.question).filter(Boolean).join(' ')} You answered in your next message.</p>;
    return (
      <dl className="cw-settled">
        {questions.map((x, i) => (said[i] ? (
          <div key={i}>
            {x.question ? <dt>{x.question}</dt> : null}
            <dd><Icon name="check" /><span>{str(said[i], 200)}</span></dd>
          </div>
        ) : null))}
      </dl>
    );
  }

  const ready = full()[at]!.length > 0;
  return (
    <div className="cw-choices" onKeyDown={onKeyDown}>
      {questions.length > 1 ? (
        <div className="cw-stepper">
          <button type="button" className="cw-icon-btn" aria-label="Previous question" disabled={at === 0 || sent} onClick={() => go(at - 1)}><ChevronLeft size={15} aria-hidden="true" /></button>
          <span className="cw-stepper-track" aria-hidden="true">{questions.map((_, i) => <i key={i} data-state={i === at ? 'on' : answers[i]!.length ? 'done' : undefined} />)}</span>
          <span className="cw-muted">{at + 1} of {questions.length}</span>
        </div>
      ) : null}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={at} initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -14 }} transition={{ duration: 0.16, ease: EASE }}>
          {q.question ? <p className="cw-question">{q.question}{q.multi ? <small>Pick any</small> : null}</p> : null}
          <div className="cw-options" role="group" aria-label={q.question || 'Options'} data-short={q.options.every((o) => !o.detail && o.label.length <= 28) || undefined}>
            {q.options.map((o, i) => {
              const on = mine.includes(o.label);
              return (
                <button key={o.label} type="button" disabled={sent} aria-pressed={on} className={`cw-choice ${o.pick ? 'is-pick' : ''} ${on ? 'is-on' : ''}`} onClick={() => pick(o.label)}>
                  <span className={`cw-key ${q.multi ? 'is-multi' : ''}`} aria-hidden="true">{on ? <Icon name="check" /> : i < 9 ? i + 1 : ''}</span>
                  <span className="cw-choice-text">
                    <b>{o.label}</b>
                    {o.detail ? <small>{o.detail}</small> : null}
                  </span>
                  {o.pick ? <span className="cw-pill">Recommended</span> : null}
                </button>
              );
            })}
          </div>
          <form className="cw-own" onSubmit={(e) => { e.preventDefault(); next(); }}>
            <input value={own} disabled={sent} maxLength={600} aria-label="Answer in your own words" placeholder="Or say it your way" onChange={(e) => setOwn(e.target.value)} />
            {!q.multi && !own.trim() && !(last && ready && !quick) && !sent ? null : (
              <button type="submit" className="cw-send" disabled={sent || !ready}>
                {sent ? 'Sent' : last ? <>Send <ArrowUp size={14} aria-hidden="true" /></> : 'Next'}
              </button>
            )}
          </form>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

type RunState = { readonly phase: 'confirm' } | { readonly phase: 'running' } | { readonly phase: 'done'; readonly ok: boolean; readonly code: number | null; readonly output: string; readonly durationMs: number; readonly error?: string; readonly sent?: boolean };

/** The output's tail, which holds the verdict, as a message the user sends back to the agent. */
export function runReport(cmd: string, r: { readonly ok: boolean; readonly code: number | null; readonly output: string; readonly error?: string }, max = 6000): string {
  const out = r.output.trim();
  const tail = out.length > max ? `…\n${out.slice(-max)}` : out;
  const status = r.error ? r.error : r.ok ? 'exit 0' : `exit ${r.code ?? 'unknown'}`;
  return `I ran \`${cmd}\` (${status}).${tail ? `\n\n\`\`\`\n${tail}\n\`\`\`` : ' No output.'}`;
}

/** One command: copy it, or (in the desktop app) run it after an inline confirmation and send the output back. */
function CommandRow({ cmd, note, cwd, env }: { readonly cmd: string; readonly note: string; readonly cwd: string; readonly env: Env }) {
  const desk = islxDesktop();
  const [run, setRun] = useState<RunState | null>(null);
  const start = async (e: { readonly isTrusted: boolean }) => {
    // Only a real click or key press confirms; a scripted el.click() is not the user saying yes.
    // ponytail: assumes nothing the agent drives sends trusted input to the SkimpCode window (its browser bridge acts on
    // its own pane). If that changes, move the confirmation back into the main process.
    if (!e.isTrusted || !desk?.runCommand || run?.phase !== 'confirm') return;
    setRun({ phase: 'running' });
    try {
      const r = await desk.runCommand(cmd);
      setRun({ phase: 'done', ...r });
    } catch (err) {
      setRun({ phase: 'done', ok: false, code: null, output: '', durationMs: 0, error: err instanceof Error ? err.message : String(err) });
    }
  };
  return (
    <li className="cw-cmd">
      <div className="cw-cmd-line">
        <code>{cmd}</code>
        <CopyButton className="cw-icon-btn" label="Copy command" text={() => cmd} />
        {desk?.runCommand ? (
          <button
            type="button"
            className="cw-icon-btn"
            aria-label="Run command"
            title="Run (asks first)"
            aria-expanded={run?.phase === 'confirm'}
            disabled={run?.phase === 'running' || run?.phase === 'confirm'}
            onClick={() => setRun({ phase: 'confirm' })}
          >
            <Icon name="play" />
          </button>
        ) : null}
      </div>
      {note ? <small>{note}</small> : null}
      {run?.phase === 'confirm' ? (
        <div
          className="cw-cmd-confirm"
          role="group"
          aria-label="Confirm running this command"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setRun(null);
          }}
        >
          <span>Run this in {cwd ? <code>{cwd}</code> : 'this project'}?</span>
          <button type="button" className="cw-btn" onClick={() => setRun(null)}>
            Cancel
          </button>
          <button type="button" className="cw-btn is-primary" autoFocus onClick={(e) => void start(e)}>
            Run
          </button>
        </div>
      ) : null}
      {run?.phase === 'running' ? <span className="cw-cmd-status">Running…</span> : null}
      {run?.phase === 'done' ? (
        <div className={`cw-cmd-result ${run.ok ? 'is-ok' : 'is-bad'}`}>
          <div className="cw-cmd-result-head">
            <span className={run.ok ? 't-ok' : 't-bad'}>{run.error ?? (run.ok ? 'Exit 0' : `Exit ${run.code ?? '?'}`)}</span>
            <span className="cw-muted">{(run.durationMs / 1000).toFixed(1)}s</span>
            <button
              type="button"
              className="cw-btn"
              disabled={run.sent}
              onClick={() => {
                setRun({ ...run, sent: true });
                void env.ctx.client.sendMessage({ prompt: runReport(cmd, run), conversationId: env.conversationId }).catch(() => setRun({ ...run, sent: false }));
              }}
            >
              {run.sent ? 'Sent' : 'Send output to agent'}
            </button>
          </div>
          {run.output.trim() ? <pre className="cw-cmd-output">{run.output.trim().slice(-12_000)}</pre> : null}
        </div>
      ) : null}
    </li>
  );
}

/** Commands for the user to run, each copyable (and runnable in the app), plus all of them at once. */
function Commands({ s, env }: { readonly s: Json; readonly env: Env }) {
  const items = arr(s.items, 12)
    .map((x) => (typeof x === 'string' ? { cmd: x } : obj(x)))
    .map((x) => ({ cmd: str(x.cmd ?? x.command, 400).trim(), note: str(x.note, 140) }))
    .filter((x) => x.cmd);
  const cwd = str(s.cwd, 200).trim();
  const all = [cwd ? `cd ${cwd}` : '', ...items.map((x) => x.cmd)].filter(Boolean).join('\n');
  return (
    <div className="cw-cmds">
      {cwd ? <span className="cw-cmd-cwd">in <code>{cwd}</code></span> : null}
      <ol className="cw-cmd-list">
        {items.map((it, i) => (
          <CommandRow key={i} cmd={it.cmd} note={it.note} cwd={cwd} env={env} />
        ))}
      </ol>
      {items.length > 1 ? (
        <CopyButton className="cw-btn cw-copy-all" label="Copy all commands" text={() => all}>
          Copy all
        </CopyButton>
      ) : null}
    </div>
  );
}

/** Model-written diff lines ("+added", "-removed", " context", "@@ hunk"), one block per file. */
function Diff({ s, openFile }: { readonly s: Json; readonly openFile?: (p: string) => void }) {
  const files = (Array.isArray(s.files) ? arr(s.files, 6) : [s]).map(obj).map((f) => ({
    path: str(f.path ?? f.file, 200),
    lines: arr(f.lines, 120).map((l) => (typeof l === 'string' ? l.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice(0, 300) : '')),
  }));
  return (
    <div className="cw-diffs">
      {files.map((f, fi) => {
        const add = f.lines.filter((l) => l.startsWith('+')).length;
        const del = f.lines.filter((l) => l.startsWith('-')).length;
        return (
          <div key={fi} className="cw-diff">
            {f.path ? (
              <div className="cw-diff-head">
                {openFile ? (
                  <button type="button" className="cw-diff-path" onClick={() => openFile(f.path)} title={`Open ${f.path}`}>{f.path}</button>
                ) : (
                  <span className="cw-diff-path">{f.path}</span>
                )}
                <span className="cw-file-stat"><span className="t-ok">+{add}</span> <span className="t-bad">−{del}</span></span>
              </div>
            ) : null}
            <pre className="cw-diff-body">
              {f.lines.map((l, i) => {
                const kind = l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx';
                return (
                  <span key={i} className={`cw-dl is-${kind}`}>
                    <i aria-hidden="true">{kind === 'add' ? '+' : kind === 'del' ? '−' : ' '}</i>
                    {kind === 'hunk' ? l : l.slice(l.startsWith(' ') || kind !== 'ctx' ? 1 : 0)}
                    {'\n'}
                  </span>
                );
              })}
            </pre>
          </div>
        );
      })}
    </div>
  );
}

const FILE_STATUS: Readonly<Record<string, readonly [string, Tone]>> = {
  added: ['A', 'ok'],
  modified: ['M', 'warn'],
  deleted: ['D', 'bad'],
  renamed: ['R', 'info'],
};

/** Files the agent read, changed or proposes, each opening in the editor. */
function Files({ s, openFile }: { readonly s: Json; readonly openFile?: (p: string) => void }) {
  const items = arr(s.items, 24)
    .map((x) => (typeof x === 'string' ? { path: x } : obj(x)))
    .map((x) => ({ path: str(x.path, 200), status: String(x.status ?? ''), add: num(x.add), del: num(x.del), note: str(x.note, 100) }))
    .filter((x) => x.path);
  return (
    <div className="cw-files">
      {items.map((f) => {
        const st = FILE_STATUS[f.status];
        return (
          <button key={f.path} type="button" className="cw-file" disabled={!openFile} onClick={() => openFile?.(f.path)} title={f.path}>
            {st ? <span className={`cw-file-status t-${st[1]}`} title={f.status}>{st[0]}</span> : <Icon name="file" />}
            <span className="cw-file-name">{f.path}</span>
            {f.note ? <span className="cw-file-note">{f.note}</span> : null}
            {f.add !== null || f.del !== null ? (
              <span className="cw-file-stat">
                {f.add !== null ? <span className="t-ok">+{f.add}</span> : null} {f.del !== null ? <span className="t-bad">−{f.del}</span> : null}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function Callout({ s }: { readonly s: Json }) {
  const t = tone(s.tone ?? 'info');
  return (
    <div className={`cw-callout t-${t}`}>
      <Icon name={t === 'warn' || t === 'bad' ? 'warning' : t === 'ok' ? 'checkcircle' : 'spark'} />
      <span>{str(s.body, 400)}</span>
    </div>
  );
}

function Kv({ s }: { readonly s: Json }) {
  const fields = arr(s.fields, 16).map(obj);
  return (
    <dl className="cw-kv">
      {fields.map((f, i) => (
        <div key={i}>
          <dt>{str(f.label, 40)}</dt>
          <dd>{str(f.value, 120)}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------------- live SkimpCode widgets (bound to the workspace, no model data) ---------------- */

function LiveAssurance({ ctx }: { readonly ctx: V4Ctx }) {
  const r = ctx.snap.latestVibecheckReport;
  const [busy, setBusy] = useState(false);
  if (!r) {
    return (
      <div className="cw-live">
        <p className="cw-muted">No assurance run for {ctx.snap.project.name} yet.</p>
        <button
          type="button"
          className="cw-btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await ctx.client.runVibecheckRepoAssurance().catch(() => undefined);
            setBusy(false);
          }}
        >
          {busy ? 'Running…' : 'Run assurance'}
        </button>
      </div>
    );
  }
  const t: Tone = r.decision === 'SHIP' ? 'ok' : r.decision === 'NO_SHIP' ? 'bad' : 'warn';
  return (
    <div className="cw-live">
      <div className="cw-metrics" style={{ gridTemplateColumns: 'repeat(3,minmax(0,1fr))' }}>
        <div className="cw-metric">
          <span className="cw-metric-label">Decision</span>
          <span className={`cw-metric-value t-${t}`}>{r.decision.replace(/_/g, ' ')}</span>
        </div>
        <div className="cw-metric">
          <span className="cw-metric-label">High findings</span>
          <span className="cw-metric-value">{r.highSeverityFindings}</span>
        </div>
        <div className="cw-metric">
          <span className="cw-metric-label">Files indexed</span>
          <span className="cw-metric-value">{r.filesIndexed}</span>
        </div>
      </div>
      <span className="cw-prov">Live · VibeCheck receipt {String(r.receiptHash).slice(0, 10)}</span>
    </div>
  );
}

function LiveChanges({ ctx, openFile, showChanges }: { readonly ctx: V4Ctx; readonly openFile?: (p: string) => void; readonly showChanges?: () => void }) {
  const ck = ctx.snap.recoveryCheckpoints.find((c) => c.affectedFiles.length > 0);
  if (!ck) return <p className="cw-muted">No changes recorded in this project yet.</p>;
  return (
    <div className="cw-live">
      {ck.affectedFiles.slice(0, 6).map((f) => (
        <button key={f.relPath} type="button" className="cw-file" onClick={() => openFile?.(f.relPath)}>
          <Icon name="file" />
          <span className="cw-file-name">{f.relPath}</span>
          <span className="cw-file-stat">
            <span className="t-ok">+{f.additions}</span> <span className="t-bad">−{f.deletions}</span>
          </span>
        </button>
      ))}
      <div className="cw-live-foot">
        <span className="cw-prov">Live · checkpoint {ck.checkpointId.slice(0, 10)} · {ck.status.replace(/_/g, ' ').toLowerCase()}</span>
        {showChanges ? (
          <button type="button" className="cw-btn" onClick={showChanges}>
            Review diff
          </button>
        ) : null}
      </div>
    </div>
  );
}

function LiveEconomics({ ctx }: { readonly ctx: V4Ctx }) {
  const e = ctx.snap.economics;
  const reuse = Math.round((e.autonomousReuseRate ?? 0) * 100);
  return (
    <div className="cw-live">
      <div className="cw-metrics" style={{ gridTemplateColumns: 'repeat(3,minmax(0,1fr))' }}>
        <div className="cw-metric">
          <span className="cw-metric-label">Runs</span>
          <span className="cw-metric-value">{e.totalRuns}</span>
        </div>
        <div className="cw-metric">
          <span className="cw-metric-label">0-token reuse</span>
          <span className="cw-metric-value t-ok">{reuse}%</span>
        </div>
        <div className="cw-metric">
          <span className="cw-metric-label">Verified receipts</span>
          <span className="cw-metric-value">{e.verifiedReceiptsCount}</span>
        </div>
      </div>
      <span className="cw-prov">Live · measured local execution ledger</span>
    </div>
  );
}

function LiveReceipt({ ctx }: { readonly ctx: V4Ctx }) {
  const t = ctx.snap.timeline;
  return (
    <div className="cw-live">
      <dl className="cw-kv">
        <div>
          <dt>Ledger</dt>
          <dd>
            #{t.seq} · {t.ledgerValid ? 'valid' : 'broken'}
          </dd>
        </div>
        <div>
          <dt>Root hash</dt>
          <dd className="cw-mono">{String(t.rootStateHash).slice(0, 18)}</dd>
        </div>
        <div>
          <dt>Sentinel</dt>
          <dd>{ctx.snap.sentinel.valid ? 'fresh' : ctx.snap.sentinel.code}</dd>
        </div>
      </dl>
      <span className="cw-prov">Live · Ed25519 receipt ledger</span>
    </div>
  );
}
