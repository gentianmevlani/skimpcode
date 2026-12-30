/**
 * Import patchbay: a column mapper for bringing a spreadsheet in, built like a patchbay. One jack per column in the file,
 * one per field Morf keeps, and a cable between them. Auto-patch reads the sample values as well as the header names,
 * so a column called `col_7` full of dates still finds "Signed up"; matches it is unsure of hang dashed until the owner
 * confirms them. Drag a jack to patch, tap to pick a cable up and tap a field to drop it, or use the keyboard: Enter
 * picks a column up, arrows choose the field, Enter drops it in.
 *
 * The owner's example "ImportPatchbay", kept as drawn (its classes prefixed `tw:`; the two flourish keyframes in
 * import-patchbay.css). Morf adds: the matcher split out into matcher.ts for reuse, StrictMode-safe cable reveals.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type Ref } from 'react';

import type { VisualMeta } from '../types';
import { KIND_LABEL, KIND_SHORT, columnInfos, kindScore, proposePatches, scoreTable, summarize, type ColumnInfo, type PatchColumn, type PatchField, type PatchMapping, type PatchSummary } from './matcher';
import '../tokens.css';
import './import-patchbay.css';

export type { PatchColumn, PatchField, PatchMapping, PatchSummary, ValueKind } from './matcher';
export { sniffValue, sniffColumn, nameScore, kindScore, scoreTable, proposePatches, columnInfos } from './matcher';

export interface ImportPatchbayProps {
  /** Columns found in the uploaded file, in file order. */
  columns: PatchColumn[];
  /** Fields Morf keeps, in board order. */
  fields: PatchField[];
  value?: PatchMapping;
  defaultValue?: PatchMapping;
  /** Fires on every patch, unpatch and auto-patch with the new mapping and its summary. */
  onValueChange?: (mapping: PatchMapping, summary: PatchSummary) => void;
  /** The primary action; disabled while a required field is empty. */
  onConfirm?: (mapping: PatchMapping) => void;
  fileName?: string;
  rowCount?: number;
  /** Below this score nothing is proposed (0–1). */
  threshold?: number;
  /** At or above this score the cable is solid; below it dashed and counted for review. */
  sureThreshold?: number;
  /** Row height in px. Rows are a fixed height so every cable is arithmetic, not a measurement. */
  rowHeight?: number;
  /** Widest the cable gutter gets, in px. */
  gutterWidth?: number;
  /** How far a cable droops, as a fraction of `gutterWidth`. */
  sag?: number;
  showSamples?: boolean;
  showKinds?: boolean;
  /** Let one column feed several fields (a full name into first and last). */
  reuseColumns?: boolean;
  /** Run the matcher once on mount instead of waiting for the button. */
  autoPatchOnMount?: boolean;
  autoPatchLabel?: string;
  confirmLabel?: string;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
}

type Held = { columnId: string; pointer: boolean };
type Point = { x: number; y: number };

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

const ROW_GAP = 8;
const CABLE_UNITS = 100;
const STAGGER_MS = 55;
const DRAG_SLOP = 5;

const rowCenter = (index: number, rowHeight: number): number => index * (rowHeight + ROW_GAP) + rowHeight / 2;

/** A hanging patch cable: both ends horizontal, the middle sagging under its own weight. */
function cablePath(y0: number, y1: number, droop: number): string {
  return `M 0 ${y0} C 42 ${(y0 + droop).toFixed(2)}, 58 ${(y1 + droop).toFixed(2)}, ${CABLE_UNITS} ${y1}`;
}

/** The cable in your hand: plugged at the jack, the free end following the pointer. */
function looseCable(y0: number, x: number, y: number, droop: number): string {
  return `M 0 ${y0} C 50 ${(y0 + droop).toFixed(2)}, ${(x - 20).toFixed(2)} ${y.toFixed(2)}, ${x.toFixed(2)} ${y.toFixed(2)}`;
}

const prefersReduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

export function ImportPatchbay({
  columns,
  fields,
  value,
  defaultValue,
  onValueChange,
  onConfirm,
  fileName,
  rowCount,
  threshold = 0.4,
  sureThreshold = 0.68,
  rowHeight = 52,
  gutterWidth = 96,
  sag = 0.18,
  showSamples = true,
  showKinds = true,
  reuseColumns = false,
  autoPatchOnMount = false,
  autoPatchLabel = 'Auto-patch',
  confirmLabel = 'Import',
  className,
  style,
  ref,
}: ImportPatchbayProps) {
  const uid = useId();
  const [internal, setInternal] = useState((defaultValue ?? {}) as PatchMapping);
  const mapping = value ?? internal;

  /** Field ids whose cable came from an inference the matcher was not sure about. */
  const [guesses, setGuesses] = useState((): ReadonlySet<string> => new Set());
  /** Cables not yet revealed by the stagger timers. */
  const [pending, setPending] = useState((): ReadonlySet<string> => new Set());
  /** Cables playing the draw flourish. */
  const [drawing, setDrawing] = useState((): ReadonlySet<string> => new Set());

  const [held, setHeld] = useState(null as Held | null);
  const [candidate, setCandidate] = useState(null as number | null);
  const [activeColumn, setActiveColumn] = useState(0);
  const [activeField, setActiveField] = useState(0);
  const [message, setMessage] = useState('');

  const gutterRef = useRef(null as SVGSVGElement | null);
  const looseRef = useRef(null as SVGPathElement | null);
  const gutterRect = useRef(null as DOMRect | null);
  const loosePoint = useRef(null as Point | null);
  const columnRefs = useRef([] as (HTMLButtonElement | null)[]);
  const fieldRefs = useRef([] as (HTMLButtonElement | null)[]);
  const timers = useRef([] as number[]);
  const pressAt = useRef(null as Point | null);
  const moved = useRef(false);

  useEffect(() => {
    const pool = timers.current;
    return () => {
      for (const t of pool) window.clearTimeout(t);
      pool.length = 0;
      // The reveal timers are gone, so nothing would ever unhide the cables they were holding back (StrictMode runs
      // this cleanup once right after the first mount, while the auto-patch is mid-stagger).
      setPending(new Set());
      setDrawing(new Set());
    };
  }, []);

  /* ---------------------------- derived data ----------------------------- */

  const infos = useMemo(() => columnInfos(columns), [columns]);
  const scores = useMemo(() => scoreTable(infos, fields), [infos, fields]);
  const proposals = useMemo(() => proposePatches(infos, fields, scores, mapping, threshold), [infos, fields, scores, mapping, threshold]);
  const summary = useMemo(() => summarize(mapping, columns, fields, guesses), [mapping, columns, fields, guesses]);

  const columnToField = useMemo(() => {
    const out = new Map<string, string>();
    for (const [fieldId, columnId] of Object.entries(mapping)) if (columnId) out.set(columnId, fieldId);
    return out;
  }, [mapping]);
  const columnIndex = useMemo(() => new Map(columns.map((c, i) => [c.id, i] as const)), [columns]);
  const infoById = useMemo(() => new Map<string, ColumnInfo>(infos.map((i) => [i.column.id, i] as const)), [infos]);

  /* ------------------------------- commits -------------------------------- */

  const commit = useCallback(
    (next: PatchMapping, nextGuesses: ReadonlySet<string>, note: string) => {
      if (value === undefined) setInternal(next);
      setGuesses(nextGuesses);
      setMessage(note);
      onValueChange?.(next, summarize(next, columns, fields, nextGuesses));
    },
    [value, onValueChange, columns, fields],
  );

  const reveal = useCallback((ids: string[], stagger: boolean) => {
    if (prefersReduced() || ids.length === 0) return;
    // Timers own the reveal, so a page that never runs an animation frame still shows every cable.
    setPending(new Set(stagger ? ids : []));
    ids.forEach((id, i) => {
      const t = window.setTimeout(() => {
        setPending((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setDrawing((prev) => new Set(prev).add(id));
        timers.current.push(
          window.setTimeout(
            () =>
              setDrawing((prev) => {
                const next = new Set(prev);
                next.delete(id);
                return next;
              }),
            320,
          ),
        );
      }, stagger ? i * STAGGER_MS : 0);
      timers.current.push(t);
    });
  }, []);

  const patch = useCallback(
    (columnId: string, fieldId: string, asGuess = false) => {
      const next: PatchMapping = {};
      const vacated: string[] = [];
      for (const [f, c] of Object.entries(mapping)) {
        if (c && (reuseColumns || c !== columnId)) next[f] = c;
        else if (c) vacated.push(f);
      }
      next[fieldId] = columnId;
      const nextGuesses = new Set(guesses);
      for (const f of vacated) nextGuesses.delete(f);
      if (asGuess) nextGuesses.add(fieldId);
      else nextGuesses.delete(fieldId);
      const column = columns.find((c) => c.id === columnId);
      const field = fields.find((f) => f.id === fieldId);
      commit(next, nextGuesses, `Patched ${column?.name ?? 'column'} into ${field?.label ?? 'field'}.`);
      reveal([fieldId], false);
    },
    [mapping, guesses, columns, fields, commit, reveal, reuseColumns],
  );

  const unpatch = useCallback(
    (fieldId: string) => {
      if (!mapping[fieldId]) return;
      const next: PatchMapping = {};
      for (const [f, c] of Object.entries(mapping)) if (c && f !== fieldId) next[f] = c;
      const nextGuesses = new Set(guesses);
      nextGuesses.delete(fieldId);
      const field = fields.find((f) => f.id === fieldId);
      commit(next, nextGuesses, `Unpatched ${field?.label ?? 'field'}.`);
    },
    [mapping, guesses, fields, commit],
  );

  const autoPatch = useCallback(() => {
    if (proposals.length === 0) return;
    const next: PatchMapping = { ...mapping };
    const nextGuesses = new Set(guesses);
    for (const p of proposals) {
      next[p.fieldId] = p.columnId;
      if (p.score < sureThreshold) nextGuesses.add(p.fieldId);
      else nextGuesses.delete(p.fieldId);
    }
    const unsure = proposals.filter((p) => p.score < sureThreshold).length;
    commit(next, nextGuesses, `Patched ${proposals.length} ${proposals.length === 1 ? 'column' : 'columns'}${unsure > 0 ? `, ${unsure} to review.` : '.'}`);
    reveal(proposals.map((p) => p.fieldId), true);
  }, [proposals, mapping, guesses, sureThreshold, commit, reveal]);

  const didMount = useRef(false);
  useEffect(() => {
    if (didMount.current || !autoPatchOnMount) return;
    didMount.current = true;
    autoPatch();
  }, [autoPatchOnMount, autoPatch]);

  /* ------------------------------- pointer -------------------------------- */

  const pointTo = useCallback(
    (clientX: number, clientY: number) => {
      const rect = gutterRect.current;
      if (!rect || rect.width === 0) return;
      // The pointer is in CSS pixels; the cable lives in the 100-unit x axis.
      const x = ((clientX - rect.left) / rect.width) * CABLE_UNITS;
      const y = clientY - rect.top;
      loosePoint.current = { x, y };
      const path = looseRef.current;
      if (path && held) path.setAttribute('d', looseCable(rowCenter(columnIndex.get(held.columnId) ?? 0, rowHeight), x, y, gutterWidth * sag));
      // Which field row is the pointer over? Arithmetic on the shared top edge, no hit-testing.
      const armed = x > CABLE_UNITS * 0.3;
      const index = Math.floor(y / (rowHeight + ROW_GAP));
      const within = y - index * (rowHeight + ROW_GAP) <= rowHeight;
      const next = armed && within && index >= 0 && index < fields.length ? index : null;
      setCandidate((prev) => (prev === next ? prev : next));
    },
    [held, columnIndex, rowHeight, gutterWidth, sag, fields.length],
  );

  useEffect(() => {
    if (!held?.pointer) return;
    const move = (e: PointerEvent) => {
      const from = pressAt.current;
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > DRAG_SLOP) moved.current = true;
      pointTo(e.clientX, e.clientY);
    };
    const up = () => {
      if (!moved.current) {
        // A tap, not a drag: latch the cable so the next tap on a field drops it in.
        const name = columns.find((c) => c.id === held.columnId)?.name ?? 'column';
        setHeld({ columnId: held.columnId, pointer: false });
        loosePoint.current = null;
        setMessage(`Holding ${name}. Tap a field to patch it, or press Escape.`);
        return;
      }
      const target = candidate !== null ? fields[candidate] : undefined;
      // Dropping on nothing puts the cable back: unpatching is only ever explicit.
      if (target) patch(held.columnId, target.id);
      else setMessage('Dropped on nothing. Nothing changed.');
      setHeld(null);
      setCandidate(null);
      loosePoint.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [held, candidate, fields, columns, patch, pointTo]);

  const pickUp = useCallback(
    (columnId: string, pointer: boolean, e?: ReactPointerEvent) => {
      gutterRect.current = gutterRef.current?.getBoundingClientRect() ?? null;
      const alreadyIn = columnToField.get(columnId);
      setHeld({ columnId, pointer });
      setCandidate(alreadyIn ? fields.findIndex((f) => f.id === alreadyIn) : null);
      const column = columns.find((c) => c.id === columnId);
      setMessage(pointer ? `Holding ${column?.name ?? 'column'}. Drop it on a field.` : `Holding ${column?.name ?? 'column'}. Arrow keys choose a field, Enter patches, Escape drops it.`);
      if (e) pointTo(e.clientX, e.clientY);
    },
    [columnToField, fields, columns, pointTo],
  );

  const cancelHold = useCallback(() => {
    setHeld(null);
    setCandidate(null);
    loosePoint.current = null;
    setMessage('Cancelled.');
  }, []);

  /* ------------------------------ keyboard -------------------------------- */

  const focusColumn = (i: number) => {
    const next = Math.max(0, Math.min(columns.length - 1, i));
    setActiveColumn(next);
    columnRefs.current[next]?.focus();
  };
  const focusField = (i: number) => {
    const next = Math.max(0, Math.min(fields.length - 1, i));
    setActiveField(next);
    fieldRefs.current[next]?.focus();
  };

  const onColumnKeyDown = (e: ReactKeyboardEvent, index: number, columnId: string) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step !== 0) {
      e.preventDefault();
      if (held) {
        const next = Math.max(0, Math.min(fields.length - 1, (candidate ?? -1) + step));
        setCandidate(next);
        setMessage(`${fields[next]?.label ?? ''}: press Enter to patch.`);
      } else focusColumn(index + step);
      return;
    }
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      focusColumn(e.key === 'Home' ? 0 : columns.length - 1);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!held) pickUp(columnId, false);
      else if (candidate !== null && fields[candidate]) {
        patch(held.columnId, fields[candidate].id);
        setHeld(null);
        setCandidate(null);
      } else setMessage('Choose a field with the arrow keys first.');
      return;
    }
    if (e.key === 'Escape' && held) {
      e.preventDefault();
      cancelHold();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const fieldId = columnToField.get(columnId);
      if (fieldId) {
        e.preventDefault();
        unpatch(fieldId);
      }
    }
  };

  const onFieldKeyDown = (e: ReactKeyboardEvent, index: number, fieldId: string) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step !== 0) {
      e.preventDefault();
      focusField(index + step);
      return;
    }
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      focusField(e.key === 'Home' ? 0 : fields.length - 1);
      return;
    }
    if (e.key === 'Escape' && held) {
      e.preventDefault();
      cancelHold();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && mapping[fieldId]) {
      e.preventDefault();
      unpatch(fieldId);
    }
  };

  const onFieldActivate = (fieldId: string) => {
    if (held) {
      patch(held.columnId, fieldId);
      setHeld(null);
      setCandidate(null);
      return;
    }
    if (guesses.has(fieldId)) {
      const next = new Set(guesses);
      next.delete(fieldId);
      setGuesses(next);
      setMessage(`Confirmed ${fields.find((f) => f.id === fieldId)?.label ?? 'field'}.`);
      return;
    }
    // Never unpatch on a plain click: pick the cable up instead. Unpatching stays on Delete/Backspace.
    const columnId = mapping[fieldId];
    if (columnId) pickUp(columnId, false);
  };

  /* -------------------------------- render -------------------------------- */

  const boardHeight = Math.max(columns.length, fields.length) * (rowHeight + ROW_GAP) - ROW_GAP || rowHeight;
  const droop = gutterWidth * sag; // pixels, kept off the fluid x axis so a cable droops the same at every width

  const cables = fields.flatMap((field, fieldIdx) => {
    const columnId = mapping[field.id];
    if (!columnId) return [];
    const colIdx = columnIndex.get(columnId);
    if (colIdx === undefined) return [];
    return [{
      key: field.id,
      d: cablePath(rowCenter(colIdx, rowHeight), rowCenter(fieldIdx, rowHeight), droop),
      guess: guesses.has(field.id),
      hidden: pending.has(field.id),
      drawing: drawing.has(field.id),
      lit: held?.columnId === columnId,
    }];
  });

  const heldFrom = held ? rowCenter(columnIndex.get(held.columnId) ?? 0, rowHeight) : 0;
  const looseD = held
    ? candidate !== null && !held.pointer
      ? cablePath(heldFrom, rowCenter(candidate, rowHeight), droop)
      : loosePoint.current
        ? looseCable(heldFrom, loosePoint.current.x, loosePoint.current.y, droop)
        : cablePath(heldFrom, heldFrom, droop)
    : '';

  const missingLabels = summary.missingRequired.map((id) => fields.find((f) => f.id === id)?.label).filter(Boolean);
  const blocked = !summary.complete || columns.length === 0;
  const unusedNote = summary.unusedColumns > 0 ? `, and ${summary.unusedColumns} column${summary.unusedColumns === 1 ? '' : 's'} will not be imported.` : '';
  const verdict =
    columns.length === 0
      ? 'Nothing to map yet.'
      : missingLabels.length > 0
        ? `${missingLabels.join(', ')} still ${missingLabels.length === 1 ? 'needs' : 'need'} a column.`
        : summary.review > 0
          ? `${summary.review} match${summary.review === 1 ? '' : 'es'} to review${unusedNote}`
          : `Every required field has a column${unusedNote || '.'}`;
  const gutterStyle = { width: `clamp(52px, 20%, ${gutterWidth}px)` };

  return (
    <div data-slot="import-patchbay" ref={ref} style={style} className={cx('vis vis-import-patchbay', 'tw:bg-card tw:text-card-foreground tw:border-border tw:w-full tw:overflow-hidden tw:rounded-xl tw:border tw:shadow-sm', className)}>
      {/* file chip + the matcher's own button */}
      <div className="tw:border-border tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-3 tw:border-b tw:px-4 tw:py-3">
        <div className="tw:flex tw:min-w-0 tw:items-center tw:gap-2.5">
          <span aria-hidden="true" className="tw:border-border tw:bg-muted tw:text-foreground tw:flex tw:size-8 tw:flex-none tw:items-center tw:justify-center tw:rounded-md tw:border tw:font-mono tw:text-[10px] tw:font-medium">CSV</span>
          <span className="tw:min-w-0">
            <span className="tw:text-foreground tw:block tw:truncate tw:text-sm tw:font-medium">{fileName ?? 'Uploaded file'}</span>
            <span className="tw:text-muted-foreground tw:block tw:text-xs tw:tabular-nums">
              {rowCount !== undefined ? `${rowCount.toLocaleString()} rows · ` : ''}
              {columns.length} {columns.length === 1 ? 'column' : 'columns'}
            </span>
          </span>
        </div>
        <button
          type="button"
          data-slot="cta-primary"
          onClick={autoPatch}
          disabled={proposals.length === 0}
          className={cx(
            'tw:border-border tw:bg-background tw:text-foreground tw:inline-flex tw:h-11 tw:flex-none tw:items-center tw:gap-2 tw:rounded-full tw:border tw:px-4 tw:text-sm tw:font-medium',
            'tw:transition-[background-color,border-color,transform] tw:duration-150 tw:ease-out',
            'tw:hover:bg-muted tw:focus-visible:ring-ring/50 tw:active:scale-[0.98] tw:focus-visible:ring-[3px] tw:focus-visible:outline-none',
            'tw:disabled:pointer-events-none tw:disabled:opacity-50',
          )}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" className="tw:text-primary tw:size-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <path d="M2 4.5h3.5a3 3 0 0 1 3 3v1a3 3 0 0 0 3 3H14" />
            <path d="M11.5 9 14 11.5 11.5 14" />
          </svg>
          {autoPatchLabel}
          {proposals.length > 0 ? ` ${proposals.length}` : ''}
        </button>
      </div>

      {/* the board */}
      <div className="tw:@container/board tw:px-4 tw:pt-4 tw:pb-1">
        <div hidden={columns.length === 0} className="tw:text-muted-foreground tw:mb-2 tw:flex tw:items-center tw:text-[11px] tw:font-medium tw:tracking-wide tw:uppercase">
          <span className="tw:min-w-0 tw:flex-1">In the file</span>
          {/* Same track as the gutter below, so the two headings stay over their own lists. */}
          <span aria-hidden="true" className="tw:flex-none" style={gutterStyle} />
          <span className="tw:min-w-0 tw:flex-1">Your fields</span>
        </div>

        {columns.length === 0 ? (
          <p className="tw:text-muted-foreground tw:border-border tw:rounded-lg tw:border tw:border-dashed tw:px-4 tw:py-10 tw:text-center tw:text-sm">Upload a file to see its columns here.</p>
        ) : (
          <div
            className="tw:flex tw:items-start"
            onBlur={(e) => {
              // Tabbing out with a cable in hand would leave it hanging with no visible way back.
              if (held && !held.pointer && !e.currentTarget.contains(e.relatedTarget)) cancelHold();
            }}
          >
            {/* columns in the file */}
            <ul aria-label="Columns in the file" className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col" style={{ gap: ROW_GAP }}>
              {columns.map((column, i) => {
                const info = infoById.get(column.id);
                const intoField = columnToField.get(column.id);
                const isHeld = held?.columnId === column.id;
                const samples = (column.samples ?? []).filter(Boolean).slice(0, 2);
                return (
                  <li key={column.id} style={{ height: rowHeight }}>
                    <button
                      type="button"
                      data-slot="column-jack"
                      data-patched={intoField ? '' : undefined}
                      ref={(el) => {
                        columnRefs.current[i] = el;
                        columnRefs.current.length = columns.length;
                      }}
                      tabIndex={i === Math.min(activeColumn, columns.length - 1) ? 0 : -1}
                      onFocus={() => setActiveColumn(i)}
                      onKeyDown={(e) => onColumnKeyDown(e, i, column.id)}
                      style={{ touchAction: 'pan-y' }}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        columnRefs.current[i]?.focus();
                        pressAt.current = { x: e.clientX, y: e.clientY };
                        moved.current = false;
                        pickUp(column.id, true, e);
                      }}
                      className={cx(
                        'tw:group tw:border-border tw:relative tw:flex tw:h-full tw:w-full tw:items-center tw:gap-2.5 tw:rounded-lg tw:border tw:pr-5 tw:pl-3 tw:text-left',
                        'tw:transition-[border-color,background-color] tw:duration-150 tw:ease-out',
                        'tw:focus-visible:ring-ring/50 tw:focus-visible:ring-[3px] tw:focus-visible:outline-none',
                        'tw:bg-background',
                        intoField ? 'tw:border-primary/40' : 'tw:hover:border-foreground/25',
                        isHeld && 'tw:border-primary tw:bg-primary/10',
                      )}
                    >
                      <span aria-hidden="true" className="tw:min-w-0 tw:flex-1">
                        <span className="tw:text-foreground tw:block tw:truncate tw:text-[13px] tw:font-medium">{column.name}</span>
                        {showSamples && samples.length > 0 ? <span className="tw:text-muted-foreground tw:block tw:truncate tw:font-mono tw:text-[11px]">{samples.join('  ·  ')}</span> : null}
                      </span>
                      {showKinds && info ? (
                        <span aria-hidden="true" className="tw:text-muted-foreground tw:flex-none tw:font-mono tw:text-[10px]">
                          <span className="tw:hidden tw:@[420px]/board:inline">{KIND_LABEL[info.kind]}</span>
                          <span className="tw:@[420px]/board:hidden">{KIND_SHORT[info.kind]}</span>
                        </span>
                      ) : null}
                      {column.issues ? <span aria-hidden="true" className="tw:text-destructive tw:flex-none tw:font-mono tw:text-[10px] tw:tabular-nums">{column.issues} bad</span> : null}
                      {/* the jack: its centre sits exactly on the gutter's left edge */}
                      <span aria-hidden="true" className={cx('tw:border-border tw:bg-background tw:absolute tw:top-1/2 tw:-right-[7px] tw:flex tw:size-3.5 tw:-translate-y-1/2 tw:items-center tw:justify-center tw:rounded-full tw:border-2', (intoField || isHeld) && 'tw:border-primary')}>
                        {intoField || isHeld ? <span className="tw:bg-primary tw:size-1.5 tw:rounded-full" /> : null}
                      </span>
                      <span className="tw:sr-only">
                        {`Column ${column.name}, ${i + 1} of ${columns.length}. `}
                        {info ? `Values look like ${KIND_LABEL[info.kind]}. ` : ''}
                        {intoField ? `Patched into ${fields.find((f) => f.id === intoField)?.label}. Press Enter to move the cable, Delete to unpatch.` : 'Not patched. Press Enter to pick it up.'}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {/* the cables */}
            <svg aria-hidden="true" ref={gutterRef} height={boardHeight} viewBox={`0 0 ${CABLE_UNITS} ${boardHeight}`} preserveAspectRatio="none" style={{ ...gutterStyle, height: boardHeight }} className="tw:flex-none tw:overflow-visible">
              {cables.map((c) => (
                <path
                  key={c.key}
                  data-slot="cable"
                  d={c.d}
                  pathLength={c.guess ? undefined : 1}
                  fill="none"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  strokeWidth={c.lit ? 2.4 : 1.75}
                  strokeDasharray={c.guess ? '5 4' : 1}
                  className={cx(c.guess ? 'tw:stroke-muted-foreground' : 'tw:stroke-primary', c.drawing && !c.guess && 'vis-ip-draw')}
                  style={{ opacity: c.hidden ? 0 : 1 }}
                />
              ))}
              {held ? (
                <path
                  ref={looseRef}
                  d={looseD}
                  fill="none"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  strokeWidth={2.4}
                  strokeDasharray={held.pointer ? undefined : '5 4'}
                  className="tw:stroke-primary"
                />
              ) : null}
            </svg>

            {/* fields SkimpCode keeps */}
            <ul aria-label="Your fields" className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col" style={{ gap: ROW_GAP }}>
              {fields.map((field, i) => {
                const columnId = mapping[field.id];
                const column = columnId ? columns.find((c) => c.id === columnId) : undefined;
                const isCandidate = held !== null && candidate === i;
                const isGuess = guesses.has(field.id);
                const info = columnId ? infoById.get(columnId) : undefined;
                const mismatch = info && field.kind && field.kind !== 'text' && kindScore(info.kind, field.kind) < 0.5;
                const missing = field.required && !columnId;
                return (
                  <li key={field.id} style={{ height: rowHeight }}>
                    <button
                      type="button"
                      data-slot="field-jack"
                      data-patched={columnId ? '' : undefined}
                      id={`${uid}-field-${field.id}`}
                      ref={(el) => {
                        fieldRefs.current[i] = el;
                        fieldRefs.current.length = fields.length;
                      }}
                      tabIndex={i === Math.min(activeField, fields.length - 1) ? 0 : -1}
                      onFocus={() => setActiveField(i)}
                      onKeyDown={(e) => onFieldKeyDown(e, i, field.id)}
                      onPointerEnter={() => held?.pointer && setCandidate(i)}
                      onClick={() => onFieldActivate(field.id)}
                      className={cx(
                        'tw:border-border tw:relative tw:flex tw:h-full tw:w-full tw:items-center tw:gap-2.5 tw:rounded-lg tw:border tw:pr-3 tw:pl-5 tw:text-left',
                        'tw:transition-[border-color,background-color] tw:duration-150 tw:ease-out',
                        'tw:focus-visible:ring-ring/50 tw:focus-visible:ring-[3px] tw:focus-visible:outline-none',
                        'tw:bg-background',
                        columnId ? 'tw:border-primary/40' : 'tw:hover:border-foreground/25',
                        missing && 'tw:border-destructive/40 tw:border-dashed',
                        isCandidate && 'tw:border-primary tw:ring-primary/40 tw:ring-2',
                      )}
                    >
                      <span aria-hidden="true" className="tw:min-w-0 tw:flex-1">
                        <span className="tw:text-foreground tw:flex tw:items-center tw:gap-1 tw:text-[13px] tw:font-medium">
                          <span className="tw:truncate">{field.label}</span>
                          {field.required ? <span className="tw:text-muted-foreground tw:flex-none tw:text-[11px]">*</span> : null}
                        </span>
                        <span className="tw:text-muted-foreground tw:block tw:truncate tw:text-[11px]">
                          {column ? <span className="tw:font-mono">{column.name}</span> : (field.hint ?? (showKinds && field.kind ? `expects ${KIND_LABEL[field.kind]}` : 'empty'))}
                        </span>
                      </span>
                      {isGuess ? (
                        <span aria-hidden="true" className="tw:text-muted-foreground tw:border-border tw:bg-background tw:flex-none tw:rounded-full tw:border tw:px-2 tw:py-0.5 tw:text-[10px] tw:font-medium">review</span>
                      ) : mismatch ? (
                        <span aria-hidden="true" className="tw:text-destructive tw:flex-none tw:font-mono tw:text-[10px]">{info ? KIND_LABEL[info.kind] : ''}?</span>
                      ) : null}
                      <span aria-hidden="true" className={cx('tw:border-border tw:bg-background tw:absolute tw:top-1/2 tw:-left-[7px] tw:flex tw:size-3.5 tw:-translate-y-1/2 tw:items-center tw:justify-center tw:rounded-full tw:border-2', (columnId || isCandidate) && 'tw:border-primary', missing && 'tw:border-destructive/60')}>
                        {columnId ? <span className={cx('tw:bg-primary tw:size-1.5 tw:rounded-full', drawing.has(field.id) && 'vis-ip-seat')} /> : null}
                      </span>
                      <span className="tw:sr-only">
                        {`${field.label}${field.required ? ', required' : ''}, field ${i + 1} of ${fields.length}. `}
                        {column ? `Patched from ${column.name}.${isGuess ? ' Low confidence: press Enter to confirm.' : ' Press Delete to unpatch.'}` : held ? 'Empty. Press Enter to patch the held column here.' : 'Empty.'}
                        {mismatch && info && field.kind ? ` Warning: those values look like ${KIND_LABEL[info.kind]}, but this field expects ${KIND_LABEL[field.kind]}.` : ''}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      {/* verdict + primary action */}
      <div className="tw:border-border tw:mt-3 tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-3 tw:border-t tw:px-4 tw:py-3">
        <p id={`${uid}-verdict`} className="tw:text-muted-foreground tw:min-w-0 tw:text-xs">
          <span className="tw:text-foreground tw:font-medium tw:tabular-nums">{summary.patched} of {summary.fields} patched</span>
          <span className="tw:mx-1.5" aria-hidden="true">·</span>
          <span className={cx(missingLabels.length > 0 && 'tw:text-destructive')}>{verdict}</span>
        </p>
        <button
          type="button"
          data-slot="confirm"
          aria-disabled={blocked || undefined}
          aria-describedby={`${uid}-verdict`}
          onClick={() => (blocked ? setMessage(verdict) : onConfirm?.(mapping))}
          className={cx(
            'tw:inline-flex tw:h-11 tw:flex-none tw:items-center tw:rounded-full tw:px-5 tw:text-sm tw:font-medium',
            'tw:transition-[background-color,color,transform] tw:duration-150 tw:ease-out',
            'tw:focus-visible:ring-ring/50 tw:focus-visible:ring-[3px] tw:focus-visible:outline-none',
            blocked ? 'tw:bg-muted tw:text-foreground tw:cursor-not-allowed' : 'tw:bg-primary tw:text-primary-foreground tw:hover:bg-primary/90 tw:active:scale-[0.98]',
          )}
        >
          {confirmLabel}
        </button>
      </div>

      <p aria-live="polite" className="tw:sr-only">{message}</p>
    </div>
  );
}

const DEMO_COLUMNS: PatchColumn[] = [
  { id: 'c0', name: 'Customer', samples: ['Dana Reyes', 'Tom Walsh', 'Priya Shah'] },
  { id: 'c1', name: 'E-Mail_Addr', samples: ['dana@example.com', 'tom@example.com'] },
  { id: 'c2', name: 'cell', samples: ['(555) 201-3344', '555-867-5309'] },
  { id: 'c3', name: 'col_7', samples: ['2026-03-14', '2026-05-02', '2026-07-21'] },
  { id: 'c4', name: 'Spent', samples: ['$1,240.00', '$86.50', '$410.00'] },
  { id: 'c5', name: 'notes', samples: ['Prefers mornings', '', 'Gate code 4410'] },
];

const DEMO_FIELDS: PatchField[] = [
  { id: 'name', label: 'Name', required: true, kind: 'text', synonyms: ['customer', 'client'] },
  { id: 'email', label: 'Email', required: true, kind: 'email' },
  { id: 'phone', label: 'Phone', kind: 'phone' },
  { id: 'since', label: 'Customer since', kind: 'date', synonyms: ['signed up', 'joined'] },
  { id: 'spend', label: 'Total spent', kind: 'currency' },
];

function Demo() {
  return <ImportPatchbay columns={DEMO_COLUMNS} fields={DEMO_FIELDS} fileName="customers.csv" rowCount={412} autoPatchOnMount />;
}

export const meta: VisualMeta = {
  id: 'import-patchbay',
  name: 'Import patchbay',
  group: 'scenes',
  description: 'Bring a spreadsheet in: cables run from each column in the file to the field it belongs in, drawn in one after another, unsure ones dashed until confirmed.',
  goodFor: ['bring in my spreadsheet', 'import my customer list', 'move my contacts over', 'here is my old CRM export'],
  Demo,
  wide: true,
};
