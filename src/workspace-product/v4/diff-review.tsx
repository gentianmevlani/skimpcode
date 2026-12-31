/* Diff review card: per-hunk accept / reject, unified or split layout, keyboard driven (j k a r u s z ⏎).
   Ported to the v4 warm-graphite palette (plain CSS in v4-live.css, `.dr-*`), animated with motion. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject, SVGProps } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { StructuredDiffHunk, StructuredFileDiff } from '../workspaceClient';

export type DiffLine = ['ctx' | 'add' | 'del', string];
export type Hunk = { id: string; scope: string; o: number; n: number; lines: DiffLine[] };
export type Verdict = 'pending' | 'accepted' | 'rejected';
export type DiffView = 'unified' | 'split';

const RH = 20;
const HEAD = 32;
const EASE = [0.2, 0.9, 0.25, 1] as const;
const SMOOTH = { type: 'spring', bounce: 0, duration: 0.36 } as const;
const SNAPPY = { type: 'spring', stiffness: 560, damping: 42, mass: 0.6 } as const;
const PRESS = { scale: 0.97 };

const INK = 'var(--dr-fg)';
const OK = 'var(--dr-ok)';
const DANGER = 'var(--dr-danger)';
const ACCENT = 'var(--dr-accent)';
const LINE = 'var(--dr-line)';

/* ---------------- adapters for the workspace diff format ---------------- */

/**
 * A hunk whose changed lines are only imports (excluding side-effect `import '...'`), type re-exports, comments or blank
 * lines, or whose added and removed lines are equal once non-string whitespace and ; , are dropped (pure formatting).
 * Review starts with these folded away.
 */
const STR_OR_WS = /(['"`])(?:\\.|(?!\1)[^\\])*\1|[\s;,]+/g;
const normFormatting = (xs: string[]) => xs.join('\n').replace(STR_OR_WS, (m) => (m[0] === "'" || m[0] === '"' || m[0] === '`' ? m : ''));

export function isMechanicalHunk(h: Hunk): boolean {
  const add = h.lines.filter(([k]) => k === 'add').map(([, t]) => t);
  const del = h.lines.filter(([k]) => k === 'del').map(([, t]) => t);
  const changed = [...add, ...del].map((t) => t.trim()).filter(Boolean);
  if (!changed.length) return true;
  const isImportOrComment = (t: string) => {
    if (/^import\s+['"`]/.test(t)) return false; // side-effect import changes runtime execution
    if (/^(?:import\b|export\s+type\b|export\s+\{[^}]*\}\s+from\b|\/\/|\/\*|\*\/)/.test(t)) return true;
    // JSDoc continuation line (`* ...` where next char is space, tab, end, or `/`), never arithmetic `* factor`
    if (/^\*(?:\s*$|\/|\s+@|\s+[A-Z]|\s+[a-z]+\s+\w+)/.test(t)) {
      return !/^\*\s*[a-z_$][\w$]*\s*(?:[;,)}\]]|$)/.test(t);
    }
    return false;
  };
  if (changed.every(isImportOrComment)) return true;
  return normFormatting(add) === normFormatting(del);
}

/** StructuredFileDiff (host format) → review hunks. */
export function toReviewHunks(diff: StructuredFileDiff): Hunk[] {
  return diff.hunks.map((h, i) => {
    const fallbackRange =
      h.newLines > 0
        ? `Lines ${h.newStart}–${h.newStart + h.newLines - 1}`
        : h.oldLines > 0
          ? `Lines ${h.oldStart}–${h.oldStart + h.oldLines - 1}`
          : `Line ${h.newStart || h.oldStart || 1}`;
    const scope = h.header.replace(/^@@[^@]*@@\s*/, '').trim() || fallbackRange;
    return {
      id: `${diff.relPath}:${i}`,
      scope,
      o: h.oldStart,
      n: h.newStart,
      lines: h.lines.map((l): DiffLine => [l.type === 'context' ? 'ctx' : l.type, l.text]),
    };
  });
}

/**
 * Rebuild a file keeping accepted hunks and reverting rejected ones.
 * `side: 'old'` starts from the pre-change text (unsaved edits); `side: 'new'` from the post-change text (applied changes).
 */
export function composeReviewed(text: string, hunks: readonly StructuredDiffHunk[], keep: (i: number) => boolean, side: 'old' | 'new'): string {
  const trailingNl = text.endsWith('\n');
  const src = text === '' ? [] : (trailingNl ? text.slice(0, -1) : text).split('\n');
  const out: string[] = [];
  let at = 0;
  hunks.forEach((h, i) => {
    const rawStart = side === 'old' ? h.oldStart : h.newStart;
    const count = side === 'old' ? h.oldLines : h.newLines;
    // Unified diff convention: when a side has 0 lines (pure insertion/deletion), `start` is the 1-based line
    // *after which* the empty region sits (0 means before line 1).
    const start = Math.min(src.length, Math.max(0, count === 0 ? rawStart : rawStart - 1));
    out.push(...src.slice(at, start));
    const useNew = keep(i);
    for (const l of h.lines) {
      if (l.type === 'context' || (l.type === 'add' && useNew) || (l.type === 'del' && !useNew)) out.push(l.text);
    }
    at = start + count;
  });
  out.push(...src.slice(at));
  if (out.length === 0) return '';
  return out.join('\n') + (trailingNl ? '\n' : '');
}

/* ---------------- component ---------------- */

function useWidth(ref: RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

export function DiffReview({
  title,
  file,
  hunks,
  applyLabel,
  doneLabel,
  onApply,
  onOpen,
  footnote,
}: {
  readonly title: string;
  readonly file: string;
  readonly hunks: Hunk[];
  /** Footer button text once every hunk has a verdict, given the accepted count. */
  readonly applyLabel?: (kept: number, total: number) => string;
  readonly doneLabel?: string;
  readonly onApply?: (verdicts: Record<string, Verdict>) => void | Promise<void>;
  readonly onOpen?: () => void;
  readonly footnote?: ReactNode;
}) {
  const [view, setView] = useState<DiffView>('unified');
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const mechanical = useMemo(() => new Set(hunks.filter(isMechanicalHunk).map((h) => h.id)), [hunks]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const folded = (h: Hunk) => mechanical.has(h.id) && !opened.has(h.id);
  const [focus, setFocus] = useState(() => Math.max(0, hunks.findIndex((h) => !isMechanicalHunk(h))));
  const [applied, setApplied] = useState(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const width = useWidth(root) || 720;
  const roomy = width >= 560;
  const split = view === 'split' && roomy;
  const body = width - 24;
  const name = file.split('/').pop() ?? file;

  const verdict = (h: Hunk) => verdicts[h.id] ?? 'pending';
  const pending = hunks.filter((h) => verdict(h) === 'pending');
  const resolved = hunks.length > 0 && !pending.length;
  const kept = hunks.filter((h) => verdict(h) === 'accepted').length;

  let adds = 0;
  let dels = 0;
  for (const h of hunks) {
    if (verdict(h) === 'rejected') continue;
    for (const [k] of h.lines) {
      if (k === 'add') adds++;
      else if (k === 'del') dels++;
    }
  }

  const decide = (v: Verdict) => {
    if (applied) return;
    const h = hunks[focus];
    if (!h || verdict(h) !== 'pending') return;
    setVerdicts((m) => ({ ...m, [h.id]: v }));
    const order = [...hunks.slice(focus + 1), ...hunks.slice(0, focus)];
    // Prefer the next unfolded pending hunk; once all unfolded hunks are decided, land on any remaining folded hunk
    // so keyboard reviewers can inspect/decide every hunk without grabbing the mouse.
    const nextUp =
      order.find((x) => x.id !== h.id && verdict(x) === 'pending' && !folded(x)) ??
      order.find((x) => x.id !== h.id && verdict(x) === 'pending');
    if (nextUp) setFocus(hunks.indexOf(nextUp));
  };
  const undo = (i = focus) => {
    if (!applied && hunks[i]) setVerdicts((m) => ({ ...m, [hunks[i]!.id]: 'pending' }));
  };
  const all = (v: Verdict) => {
    if (applied) return;
    setVerdicts((m) => Object.fromEntries(hunks.map((h) => [h.id, m[h.id] && m[h.id] !== 'pending' ? m[h.id]! : v])));
  };
  const apply = async () => {
    if (!resolved || applied || busy) return;
    setBusy(true);
    try {
      await onApply?.(Object.fromEntries(hunks.map((h) => [h.id, verdict(h)])));
      setApplied(true);
    } finally {
      setBusy(false);
    }
  };
  // j / k step across every hunk (including folded mechanical hunks) so z can unfold or fold any hunk from the keyboard.
  const move = (d: number) =>
    setFocus((f) => {
      const next = f + d;
      return next >= 0 && next < hunks.length ? next : f;
    });
  const toggleFold = (h: Hunk | undefined = hunks[focus]) => {
    if (!h || !mechanical.has(h.id)) return;
    setOpened((o) => { const n = new Set(o); if (n.has(h.id)) n.delete(h.id); else n.add(h.id); return n; });
  };
  const toggleView = () => setView((v) => (v === 'unified' ? 'split' : 'unified'));

  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if ((e.target as HTMLElement).closest('input, textarea')) return;
    const run: Record<string, () => void> = {
      j: () => move(1),
      k: () => move(-1),
      a: () => decide('accepted'),
      r: () => decide('rejected'),
      u: () => undo(),
      s: toggleView,
      z: () => toggleFold(),
      enter: () => void apply(),
    };
    const f = run[e.key.toLowerCase()];
    if (f) {
      e.preventDefault();
      f();
    }
  };

  useEffect(() => {
    const box = scroller.current;
    const el = box?.querySelector<HTMLElement>(`[data-hunk="${focus}"]`);
    if (!box || !el) return;
    const top = el.offsetTop - 12;
    const bottom = el.offsetTop + el.offsetHeight + 12;
    if (top < box.scrollTop) box.scrollTo({ top, behavior: 'smooth' });
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTo({ top: Math.min(top, bottom - box.clientHeight), behavior: 'smooth' });
  }, [focus, view]);

  const status = applied
    ? (doneLabel ?? `Applied to ${name}`)
    : resolved
      ? `${kept} accepted · ${hunks.length - kept} rejected`
      : `${pending.length} of ${hunks.length} left to review`;

  const footView = applied ? 'applied' : resolved ? 'apply' : 'review';

  return (
    <div ref={root} className="dr" data-slot="diff-review" tabIndex={0} onKeyDown={onKey} aria-label={`Review changes to ${file}`}>
      <header className="dr-head">
        <FileGlyph name={file} size={30} />
        <div className="dr-head-text">
          <p className="dr-title">{title}</p>
          <p className="dr-sub">
            <span className="dr-path">
              {file.slice(0, file.lastIndexOf('/') + 1)}
              <span className="dr-ink2">{name}</span>
            </span>
            <span className="dr-stats">
              <span className="dr-counts">
                <span style={{ color: SIGN.add }}>
                  +<RollingText text={String(adds)} />
                </span>
                <span style={{ color: SIGN.del }}>
                  −<RollingText text={String(dels)} />
                </span>
              </span>
              <Ticks adds={adds} dels={dels} />
            </span>
          </p>
        </div>
        {roomy ? <Segmented value={view} onChange={setView} /> : null}
      </header>

      <div ref={scroller} className="dr-scroll">
        <div className="dr-stack">
          {hunks.length === 0 ? <p className="dr-end">No textual changes in {name}</p> : null}
          {hunks.map((h, i) => folded(h) ? (
            <button
              key={h.id}
              type="button"
              data-hunk={i}
              aria-expanded={false}
              className={`dr-folded ${focus === i && !applied ? 'focused' : ''}`}
              title="Only imports, comments or formatting change here. Click (or z) to show."
              onClick={() => { setFocus(i); toggleFold(h); root.current?.focus({ preventScroll: true }); }}
            >
              {h.lines.filter(([k]) => k !== 'ctx').length} import / formatting lines · {verdict(h) === 'pending' ? 'not reviewed' : verdict(h)} · show
            </button>
          ) : (
            <HunkView
              key={h.id}
              index={i}
              h={h}
              verdict={verdict(h)}
              split={split}
              body={body}
              focused={focus === i && !applied}
              canDecide={!applied}
              onPick={() => {
                setFocus(i);
                root.current?.focus({ preventScroll: true });
              }}
              onDecide={(v) => {
                setFocus(i);
                if (v === 'pending') undo(i);
                else if (verdict(h) === 'pending') setVerdicts((m) => ({ ...m, [h.id]: v }));
              }}
            />
          ))}
          {hunks.length > 0 ? (
            <motion.p className="dr-end" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3, delay: 0.2, ease: EASE }}>
              <span className="dr-rule" />
              No other changes in {name}
              <span className="dr-rule" />
            </motion.p>
          ) : null}
        </div>
      </div>

      <footer className="dr-foot">
        <span className="dr-pips" aria-hidden>
          {hunks.map((h, i) => {
            const v = verdict(h);
            const here = focus === i && !applied;
            return (
              <motion.span
                key={h.id}
                className="dr-pip"
                initial={false}
                animate={{
                  backgroundColor: here ? ACCENT : v === 'accepted' ? OK : v === 'rejected' ? DANGER : `color-mix(in oklch, ${INK} 28%, transparent)`,
                  scaleY: here ? 1.6 : 1,
                }}
                transition={SMOOTH}
              />
            );
          })}
        </span>
        <span className="dr-status-wrap">
          <AnimatePresence initial={false}>
            <motion.span key={status} className="dr-status" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22, ease: EASE }}>
              {busy ? <Spinner size={12} /> : null}
              {applied ? <Check size={14} strokeWidth={2.6} style={{ color: OK }} /> : null}
              <Status text={status} />
            </motion.span>
          </AnimatePresence>
        </span>
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            key={footView}
            className="dr-actions"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1, transition: { duration: 0.22, delay: 0.06, ease: EASE } }}
            exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1, ease: EASE } }}
          >
            {footView === 'review' ? (
              <>
                <Button variant="ghost" disabled={!hunks.length} onClick={() => all('rejected')}>
                  Reject<span className="dr-wide"> all</span>
                </Button>
                <Button variant="primary" disabled={!hunks.length} onClick={() => all('accepted')}>
                  Accept<span className="dr-wide"> all</span>
                </Button>
              </>
            ) : footView === 'apply' ? (
              <Button variant="primary" disabled={busy} onClick={() => void apply()}>
                {applyLabel ? applyLabel(kept, hunks.length) : kept ? `Apply ${kept} ${kept === 1 ? 'change' : 'changes'}` : 'Discard all'}
                <ReturnKey />
              </Button>
            ) : (
              <Button variant="secondary" onClick={onOpen}>
                Open<span className="dr-wide"> {name}</span>
                <ArrowUpRight size={13} className="dr-muted" />
              </Button>
            )}
          </motion.span>
        </AnimatePresence>
      </footer>
      {footnote ? <p className="dr-footnote">{footnote}</p> : null}
    </div>
  );
}

/* ---------------- hunks ---------------- */

type Num = { k: DiffLine[0]; text: string; o: number; n: number; i: number };
type Row = { l: Num; num: number; y: number; side: 'full' | 'left' | 'right'; tone: 'ctx' | 'add' | 'del'; gone: boolean; hl?: ReadonlySet<number> };
type Fill = { key: string; y: number; side: 'left' | 'right' };

const TOKEN = /\s+|\w+|'[^']*'?|"[^"]*"?|[^\w\s]/g;
const lex = (s: string) => s.match(TOKEN) ?? [];

/**
 * Which tokens changed between a removed line and the line that replaced it, word by word: shared prefix and suffix
 * are skipped, the middle is aligned by longest common subsequence, so `a >= b && ok` → `a > b && !ok` marks just
 * `>=`/`>` and `!`. A rewrite (over 70% of either line's ink changed) or a huge middle gets no marks: whole-line colour
 * says it better than confetti.
 */
export function changedTokens(a: string, b: string): [ReadonlySet<number>, ReadonlySet<number>] | null {
  const x = lex(a);
  const y = lex(b);
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0;
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  const mx = x.slice(p, x.length - s);
  const my = y.slice(p, y.length - s);
  if (mx.length * my.length > 6400) return null;
  // LCS table over the middle, filled from the end so the walk below goes forward.
  const dp = Array.from({ length: mx.length + 1 }, () => new Array<number>(my.length + 1).fill(0));
  for (let i = mx.length - 1; i >= 0; i--) for (let j = my.length - 1; j >= 0; j--) dp[i]![j] = mx[i] === my[j] ? 1 + dp[i + 1]![j + 1]! : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const ox = new Set<number>();
  const oy = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < mx.length || j < my.length) {
    if (i < mx.length && j < my.length && mx[i] === my[j]) { i++; j++; }
    else if (j >= my.length || (i < mx.length && dp[i + 1]![j]! >= dp[i]![j + 1]!)) ox.add(p + i++);
    else oy.add(p + j++);
  }
  // Whitespace alone is not a change worth marking.
  for (const [set, toks] of [[ox, x], [oy, y]] as const) for (const k of [...set]) if (!toks[k]!.trim()) set.delete(k);
  const ink = (toks: string[], set: ReadonlySet<number>) => {
    const all = toks.join('').replace(/\s/g, '').length || 1;
    return [...set].reduce((n, k) => n + toks[k]!.replace(/\s/g, '').length, 0) / all;
  };
  if (ink(x, ox) > 0.7 || ink(y, oy) > 0.7) return null;
  return [ox, oy];
}

function place(lines: Num[], verdict: Verdict, split: boolean, hid: string) {
  const rows: Row[] = [];
  const fills: Fill[] = [];
  let y = 0;
  for (let i = 0; i < lines.length; ) {
    const l = lines[i]!;
    if (verdict !== 'pending' || l.k === 'ctx') {
      const gone = (verdict === 'accepted' && l.k === 'del') || (verdict === 'rejected' && l.k === 'add');
      const num = verdict === 'rejected' || (verdict === 'pending' && l.k === 'del') ? l.o : l.n;
      rows.push({ l, num, y, side: 'full', tone: verdict === 'pending' ? l.k : 'ctx', gone });
      if (!gone) y++;
      i++;
      continue;
    }
    const start = i;
    const out: Num[] = [];
    const inn: Num[] = [];
    while (i < lines.length && lines[i]!.k === 'del') out.push(lines[i++]!);
    while (i < lines.length && lines[i]!.k === 'add') inn.push(lines[i++]!);
    const marks = out.map((d, k) => (inn[k] ? changedTokens(d.text, inn[k]!.text) : null));
    out.forEach((ln, k) => rows.push({ l: ln, num: ln.o, y: y + k, side: split ? 'left' : 'full', tone: 'del', gone: false, hl: marks[k]?.[0] }));
    inn.forEach((ln, k) => rows.push({ l: ln, num: ln.n, y: split ? y + k : y + out.length + k, side: split ? 'right' : 'full', tone: 'add', gone: false, hl: marks[k]?.[1] }));
    if (split) {
      for (let k = Math.min(out.length, inn.length); k < Math.max(out.length, inn.length); k++) fills.push({ key: `${hid}-${start}-${k}`, y: y + k, side: out.length < inn.length ? 'left' : 'right' });
      y += Math.max(out.length, inn.length);
    } else y += out.length + inn.length;
  }
  return { rows, fills, height: y };
}

function HunkView({
  h,
  index,
  verdict,
  split,
  body,
  focused,
  canDecide,
  onPick,
  onDecide,
}: {
  h: Hunk;
  index: number;
  verdict: Verdict;
  split: boolean;
  body: number;
  focused: boolean;
  canDecide: boolean;
  onPick: () => void;
  onDecide: (v: Verdict) => void;
}) {
  const numbered = useMemo(() => {
    let o = h.o;
    let n = h.n;
    return h.lines.map(([k, text], i): Num => ({ k, text, i, o: k === 'add' ? 0 : o++, n: k === 'del' ? 0 : n++ }));
  }, [h]);
  const { rows, fills, height } = place(numbered, verdict, split, h.id);
  const nc = h.lines.filter(([k]) => k !== 'del').length;
  const widest = h.lines.reduce((m, [, t]) => Math.max(m, t.length), 0);

  return (
    <motion.section
      data-hunk={index}
      onPointerDown={onPick}
      className="dr-hunk"
      style={{ boxShadow: focused ? `0 0 0 1.5px ${ACCENT}` : `0 0 0 1px ${LINE}` }}
      initial={{ opacity: 0, height: HEAD }}
      animate={{ opacity: 1, height: HEAD + height * RH }}
      transition={{ height: SMOOTH, opacity: { duration: 0.2, ease: EASE } }}
    >
      <div className="dr-hunk-head">
        <span className="dr-scope">
          <span aria-hidden className="dr-fn">
            ƒ
          </span>
          <span className="dr-trunc">{h.scope}</span>
        </span>
        {h.scope.startsWith('Lines ') ? null : (
          <span className="dr-lines">
            Lines {h.n}–{h.n + Math.max(0, nc - 1)}
          </span>
        )}
        <span className="dr-flex" />
        <Verdicts verdict={verdict} canDecide={canDecide} focused={focused} onDecide={onDecide} />
      </div>

      <div className="dr-hunk-body" style={{ height: height * RH }}>
        <div className="dr-hunk-inner" style={{ minWidth: split ? undefined : `calc(${widest}ch + 4.5rem)` }}>
          {rows.map((r) => (
            <RowView key={r.l.i} r={r} split={split} body={body} />
          ))}
          <AnimatePresence>
            {fills.map((f) => (
              <motion.span
                key={f.key}
                className="dr-fill"
                style={{ left: f.side === 'right' ? '50%' : 0, y: f.y * RH }}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: 0.25, delay: 0.15, ease: EASE } }}
                exit={{ opacity: 0, transition: { duration: 0.12, ease: EASE } }}
              />
            ))}
          </AnimatePresence>
          <motion.span aria-hidden className="dr-divider" initial={false} animate={{ opacity: split ? 1 : 0 }} transition={{ duration: 0.2, ease: EASE }} />
        </div>
      </div>
    </motion.section>
  );
}

const TINT = { ctx: 'transparent', add: 'var(--dr-tint-add)', del: 'var(--dr-tint-del)' };
const MARK = { add: 'var(--dr-mark-add)', del: 'var(--dr-mark-del)' };
const SIGN = { add: `color-mix(in oklch, ${OK} 85%, ${INK})`, del: `color-mix(in oklch, ${DANGER} 85%, ${INK})` };

function RowView({ r, split, body }: { r: Row; split: boolean; body: number }) {
  const full = r.side === 'full';
  const at = { y: r.y * RH, x: r.side === 'right' ? body / 2 : 0, width: full ? '100%' : '50%' };
  return (
    <motion.div
      className="dr-row"
      style={{ background: TINT[r.tone], zIndex: r.gone ? 0 : 1, pointerEvents: r.gone ? 'none' : undefined }}
      initial={{ opacity: 0, ...at }}
      animate={{ opacity: r.gone ? 0 : 1, ...at }}
      transition={{ default: SMOOTH, opacity: { duration: r.gone ? 0.14 : 0.3, ease: EASE } }}
    >
      <motion.div className="dr-row-half" initial={false} animate={{ width: full && split ? '50%' : '100%' }} transition={SMOOTH}>
        <Seg num={full && split && r.l.k === 'ctx' ? r.l.o : r.num} tone={r.tone} text={r.l.text} hl={r.hl} />
      </motion.div>
      {full ? (
        <motion.div className="dr-row-half dr-row-right" initial={false} animate={{ opacity: split ? 1 : 0 }} transition={{ duration: 0.2, delay: split ? 0.12 : 0, ease: EASE }}>
          <Seg num={r.num} tone={r.tone} text={r.l.text} />
        </motion.div>
      ) : null}
    </motion.div>
  );
}

const KW = new Set(['export', 'const', 'let', 'var', 'function', 'return', 'if', 'else', 'await', 'async', 'import', 'from', 'type', 'interface', 'new', 'true', 'false', 'null', 'undefined', 'class', 'extends']);

function Seg({ num, tone, text, hl }: { num: number; tone: Row['tone']; text: string; hl?: ReadonlySet<number> }) {
  const toks = lex(text);
  return (
    <div className="dr-seg">
      {tone !== 'ctx' ? <span aria-hidden className="dr-seg-bar" style={{ background: SIGN[tone] }} /> : null}
      <span className="dr-num" style={{ color: tone === 'ctx' ? `color-mix(in oklch, ${INK} 32%, transparent)` : `color-mix(in oklch, ${SIGN[tone]} 70%, var(--dr-muted))` }}>
        {num || ''}
      </span>
      <span className="dr-sign" style={{ color: tone === 'ctx' ? undefined : SIGN[tone] }}>
        {tone === 'add' ? '+' : tone === 'del' ? '−' : ''}
      </span>
      <span className="dr-code">
        {toks.map((t, i) => {
          const on = Boolean(hl && tone !== 'ctx' && hl.has(i));
          // Round the outer corners of each run of marked tokens.
          const first = on && !hl!.has(i - 1);
          const last = on && !hl!.has(i + 1);
          return (
            <span
              key={i}
              className="dr-tok"
              style={{
                ...syntax(t, toks[i + 1]),
                background: on ? MARK[tone as 'add' | 'del'] : undefined,
                borderRadius: on ? `${first ? 3 : 0}px ${last ? 3 : 0}px ${last ? 3 : 0}px ${first ? 3 : 0}px` : undefined,
              }}
            >
              {t}
            </span>
          );
        })}
      </span>
    </div>
  );
}

function syntax(t: string, next?: string): CSSProperties | undefined {
  if (/^\s/.test(t)) return undefined;
  if (KW.has(t)) return { color: INK, fontWeight: 500 };
  if (/^['"\d]/.test(t)) return { color: INK };
  if (/^\w/.test(t)) return next === '(' ? { color: INK } : undefined;
  return { color: `color-mix(in oklch, ${INK} 40%, transparent)` };
}

const TICKS = 22;

function Ticks({ adds, dels }: { adds: number; dels: number }) {
  const total = adds + dels;
  const k = total > TICKS ? TICKS / total : 1;
  const a = Math.round(adds * k);
  const d = Math.min(TICKS - a, Math.max(dels ? 1 : 0, Math.round(dels * k)));
  return (
    <span className="dr-ticks" aria-hidden>
      {Array.from({ length: TICKS }, (_, i) => (
        <span
          key={i}
          className="dr-tick"
          style={{ height: i < a + d ? 10 : 6, background: i < a ? SIGN.add : i < a + d ? SIGN.del : `color-mix(in oklch, ${INK} 14%, transparent)` }}
        />
      ))}
    </span>
  );
}

function Status({ text }: { text: string }) {
  const m = text.match(/^(\d+ of \d+|\d+ accepted · \d+ rejected)(.*)$/);
  return m ? (
    <span>
      <span className="dr-fg">{m[1]}</span>
      {m[2]}
    </span>
  ) : (
    <span className="dr-ink2">{text}</span>
  );
}

function Verdicts({ verdict, canDecide, focused, onDecide }: { verdict: Verdict; canDecide: boolean; focused: boolean; onDecide: (v: Verdict) => void }) {
  const state = verdict !== 'pending' ? verdict : canDecide ? 'ask' : 'wait';
  return (
    <span className="dr-verdicts">
      <AnimatePresence initial={false} mode="popLayout">
        {state === 'ask' ? (
          <motion.span key="ask" className="dr-verdict-row" {...fade}>
            <Small onClick={() => onDecide('rejected')} hint="R" focused={focused}>
              <Close size={12} />
              Reject
            </Small>
            <Small onClick={() => onDecide('accepted')} hint="A" focused={focused} strong>
              <Check size={12} strokeWidth={2.6} />
              Accept
            </Small>
          </motion.span>
        ) : null}
        {state === 'accepted' || state === 'rejected' ? (
          <motion.span key={state} className="dr-verdict-row" {...fade}>
            <button type="button" className="dr-undo" onPointerDown={(e) => e.stopPropagation()} onClick={() => onDecide('pending')}>
              Undo
            </button>
            <Mark ok={state === 'accepted'} />
          </motion.span>
        ) : null}
      </AnimatePresence>
    </span>
  );
}

const fade = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.18, ease: EASE },
};

function Mark({ ok }: { ok: boolean }) {
  const c = ok ? OK : DANGER;
  return (
    <motion.span
      className="dr-mark"
      style={{ color: c, background: `color-mix(in oklch, ${c} 16%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in oklch, ${c} 38%, transparent)` }}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE }}
    >
      {ok ? 'Accepted' : 'Rejected'}
    </motion.span>
  );
}

function Small({ onClick, hint, focused, strong, children }: { onClick: () => void; hint: string; focused: boolean; strong?: boolean; children: ReactNode }) {
  return (
    <motion.button
      type="button"
      whileTap={PRESS}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
      className={`dr-small ${strong ? (focused ? 'is-strong-on' : 'is-strong') : ''}`}
    >
      {children}
      <span className="dr-hint" style={{ opacity: focused ? 1 : 0.45 }}>
        {hint}
      </span>
    </motion.button>
  );
}

function Segmented({ value, onChange }: { value: DiffView; onChange: (v: DiffView) => void }) {
  return (
    <span role="radiogroup" aria-label="Diff layout" className="dr-seg-ctl">
      {(['unified', 'split'] as const).map((v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)} className={`dr-seg-btn ${value === v ? 'is-on' : ''}`}>
          {value === v ? <motion.span layoutId="dr-seg-pill" className="dr-seg-pill" transition={SNAPPY} /> : null}
          <span className="dr-seg-label">{v}</span>
        </button>
      ))}
    </span>
  );
}

function Button({
  variant = 'secondary',
  children,
  disabled,
  onClick,
}: {
  variant?: 'primary' | 'secondary' | 'ghost';
  children?: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <motion.button type="button" whileTap={disabled ? undefined : PRESS} disabled={disabled} onClick={onClick} className={`dr-btn is-${variant}`}>
      {children}
    </motion.button>
  );
}

function ReturnKey() {
  return (
    <kbd className="dr-kbd">
      <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Return">
        <path d="M18.5 5.5V11a3 3 0 0 1-3 3H5.5M10 9.5 5.5 14l4.5 4.5" />
      </svg>
    </kbd>
  );
}

const ROLL = { type: 'spring', stiffness: 380, damping: 34, mass: 0.8 } as const;

function RollingText({ text }: { text: string }) {
  const chars = [...text];
  return (
    <span className="dr-roll">
      <span className="dr-sr">{text}</span>
      {chars.map((c, i) => {
        const key = chars.length - i;
        return /\d/.test(c) ? (
          <Digit key={key} d={+c} />
        ) : (
          <span key={`${key}${c}`} aria-hidden>
            {c}
          </span>
        );
      })}
    </span>
  );
}

function Digit({ d }: { d: number }) {
  return (
    <span aria-hidden className="dr-digit">
      <motion.span className="dr-digit-col" initial={false} animate={{ y: `${-d * 10}%` }} transition={ROLL}>
        {Array.from({ length: 10 }, (_, n) => (
          <span key={n} className="dr-digit-n">
            {n}
          </span>
        ))}
      </motion.span>
    </span>
  );
}

const FILE_KIND: [RegExp, string][] = [
  [/^pdf$/, 'oklch(0.74 0.14 18)'],
  [/^(fig|sketch|xd)$/, 'oklch(0.74 0.15 300)'],
  [/^(mp4|mov|webm)$/, 'oklch(0.74 0.13 268)'],
  [/^(png|jpe?g|gif|webp|svg)$/, 'oklch(0.76 0.12 160)'],
  [/^(ts|tsx|js|jsx|mjs|cjs|json)$/, 'oklch(0.76 0.11 238)'],
  [/^(md|mdx|txt)$/, 'oklch(0.78 0.06 70)'],
  [/^(css|scss|html)$/, 'oklch(0.74 0.13 330)'],
  [/^(csv|xlsx?)$/, 'oklch(0.76 0.12 150)'],
  [/^(zip|tar|gz)$/, 'oklch(0.8 0.12 75)'],
];

function FileGlyph({ name, size = 34 }: { name: string; size?: number }) {
  const raw = name.includes('.') ? name.split('.').pop()! : '';
  const ext = raw.slice(0, 4).toUpperCase();
  const tint = FILE_KIND.find(([re]) => re.test(raw.toLowerCase()))?.[1] ?? null;
  const edge = `color-mix(in oklch, ${INK} 14%, transparent)`;
  return (
    <svg aria-hidden width={Math.round(size * (28 / 34))} height={size} viewBox="0 0 28 34" fill="none" className="dr-glyph">
      <path d="M5 .5h12.4c.8 0 1.5.3 2.1.9l7.1 7.1c.6.6.9 1.3.9 2.1V29a4.5 4.5 0 0 1-4.5 4.5H5A4.5 4.5 0 0 1 .5 29V5A4.5 4.5 0 0 1 5 .5Z" style={{ fill: 'var(--dr-raised)', stroke: edge }} />
      <path
        d="M17.5.8V6A3.5 3.5 0 0 0 21 9.5h6.2Z"
        strokeLinejoin="round"
        style={{ fill: tint ? `color-mix(in oklch, ${tint} 22%, var(--dr-raised))` : `color-mix(in oklch, ${INK} 6%, var(--dr-raised))`, stroke: tint ? `color-mix(in oklch, ${tint} 55%, transparent)` : edge }}
      />
      {ext ? (
        <text x="14" y="27.5" textAnchor="middle" fontSize="6.4" fontWeight="650" letterSpacing="0.3" style={{ fontFamily: 'inherit', fill: tint ?? 'var(--dr-muted)' }}>
          {ext}
        </text>
      ) : null}
    </svg>
  );
}

function Spinner({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="dr-spin">
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.75" />
      <path d="M14.25 8A6.25 6.25 0 0 0 8 1.75" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 20, children, ...rest }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...rest}>
      {children}
    </svg>
  );
}

const Close = (p: IconProps) => (
  <Svg {...p}>
    <path d="M7 7l10 10M17 7 7 17" />
  </Svg>
);

const Check = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Svg>
);

const ArrowUpRight = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 16 16 8" />
    <path d="M9.5 6.8h7.7v7.7z" fill="currentColor" />
  </Svg>
);
