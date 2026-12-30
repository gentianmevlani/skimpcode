/**
 * Bring a spreadsheet in: one glass panel over Morf's desktop, in the connected-apps panel's look (its own classes: the patchbay inside keeps its own buttons). Three steps and no
 * more: choose or drop a file; see what Morf thinks it is, with every column patched to a field on the owner's patchbay
 * and the count of what will come in; then it is in, and Morf offers the questions it can now answer.
 *
 * Nothing is written before Import is pressed, and a sample business is never written. Opened by words ("import my
 * customers"), from Connected apps, or by dropping a file on the desktop.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';

import { isSampleStore } from '../answers/sample/mode';
import { useLocalStore, useRefreshStore } from '../data/StoreProvider';
import type { LocalStore } from '../data/local-store';
import { ImportPatchbay, type PatchMapping } from '../visuals/import-patchbay';
import { planImport, planLine, writeImport, SAMPLE_REFUSAL } from './apply';
import { parseDelimited, type Table } from './csv';
import { closeImport, importPanel, openImport } from './state';
import { NOT_A_WORKBOOK, readWorkbook } from './xlsx';
import { IMPORT_TARGETS, TARGET_LABEL, columnsOf, detect, fieldsOf, missingFor, type Detected, type ImportTarget } from './targets';
import './import.css';


const MAX_BYTES = 30 * 1024 * 1024;
const NOT_TEXT = /\.(xls|numbers|ods|pdf)$/i;
const WORKBOOK = /\.xlsx$/i;

/** What Morf is asked the moment a file is in: the first answer it feeds. */
const NEXT = { items: ["What's running low?"], sales: ['How are sales doing?'] } as const;

/** What each kind of file lets Morf answer, said on the first step. */
const KINDS: readonly { readonly name: string; readonly gives: string }[] = [
  { name: 'Sales', gives: 'How sales are doing, what sells best, who buys the most' },
  { name: 'Items and stock', gives: 'What is running low and what to order' },
  { name: 'Customers', gives: 'Everyone you sell to, in one place' },
];

interface Loaded { readonly name: string; readonly table: Table; readonly detected: Detected; /** Something to tell the owner about how the file was read. */ readonly note: string | null }
type Step =
  | { readonly at: 'pick'; readonly note: string | null }
  | { readonly at: 'map'; readonly file: Loaded; readonly target: ImportTarget; readonly mapping: PatchMapping; readonly busy: boolean; readonly note: string | null }
  | { readonly at: 'done'; readonly target: ImportTarget; readonly say: string };

function loadedFrom(name: string, table: Table, note: string | null = null): Loaded | string {
  if (!table.headers.length || !table.rows.length) return `${name} has no rows to bring in.`;
  return { name, table, detected: detect(table), note };
}

export function readFileText(name: string, text: string): Loaded | string {
  if (NOT_TEXT.test(name)) return `SkimpCode reads Excel (.xlsx) and CSV files. Open ${name} and save it as one of those, then bring that in.`;
  return loadedFrom(name, parseDelimited(text));
}

/** An Excel workbook: its first sheet with rows, and a line saying so when there are others. */
export async function readFileBytes(name: string, bytes: Uint8Array): Promise<Loaded | string> {
  try {
    const book = await readWorkbook(bytes);
    const note = book.others.length ? `SkimpCode read the sheet "${book.sheet}". ${book.others.length === 1 ? `"${book.others[0]}" was` : `${book.others.length} other sheets were`} left out: save a sheet as its own file to bring it in.` : null;
    return loadedFrom(name, book.table, note);
  } catch (e) {
    return e instanceof Error && e.message === NOT_A_WORKBOOK ? NOT_A_WORKBOOK : `${name} could not be read.`;
  }
}

export interface ImportPanelProps {
  /** Asks Morf a question (the done step's chips). */
  onAsk?(question: string): void;
  /** Says a line over the desktop. */
  onSay?(line: string): void;
}

export function ImportPanel({ onAsk, onSay }: ImportPanelProps): ReactElement | null {
  const { open } = useSyncExternalStore(importPanel.subscribe, importPanel.get, importPanel.get);
  const store = useLocalStore();
  const refresh = useRefreshStore();
  const [step, setStep] = useState<Step>({ at: 'pick', note: null });
  const [over, setOver] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  // The patchbay draws light or dark by the nearest surface that says which (visuals/tokens.css). The panel says it,
  // from the colour its own text has here, so the board on it is never the other one.
  const [scheme, setScheme] = useState<'light' | 'dark'>('light');
  const input = useRef<HTMLInputElement | null>(null);

  const take = useCallback(async (file: File) => {
    if (file.size > MAX_BYTES) { setStep({ at: 'pick', note: `${file.name} is too big to read at once. Split it by year and bring each part in.` }); return; }
    let loaded: Loaded | string;
    try {
      loaded = WORKBOOK.test(file.name) ? await readFileBytes(file.name, new Uint8Array(await file.arrayBuffer())) : readFileText(file.name, NOT_TEXT.test(file.name) ? '' : await file.text());
    } catch { loaded = `${file.name} could not be read.`; }
    if (typeof loaded === 'string') { setStep({ at: 'pick', note: loaded }); return; }
    const target = loaded.detected.target ?? 'customers';
    setStep({ at: 'map', file: loaded, target, mapping: loaded.detected.mappings[target], busy: false, note: loaded.detected.target ? loaded.note : "SkimpCode can't tell what this file is. Pick what it holds, then patch its columns." });
  }, []);

  // A file dropped anywhere on Morf's desktop opens the panel with it.
  useEffect(() => {
    const hasFile = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onOver = (e: DragEvent) => { if (!hasFile(e)) return; e.preventDefault(); if (importPanel.get().open) setOver(true); };
    const onLeave = () => setOver(false);
    const onDrop = (e: DragEvent) => {
      const file = e.dataTransfer?.files?.[0];
      // A picture is not a spreadsheet: the photo tools take those (day-tools/DayToolLayers.tsx).
      if (!file || file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name)) return;
      e.preventDefault();
      setOver(false);
      openImport();
      void take(file);
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => { window.removeEventListener('dragover', onOver); window.removeEventListener('dragleave', onLeave); window.removeEventListener('drop', onDrop); };
  }, [take]);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') closeImport(); };
    window.addEventListener('keydown', key);
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.focus();
    return () => { window.removeEventListener('keydown', key); before?.focus?.(); };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !box.current) return;
    const rgb = getComputedStyle(box.current).color.match(/[\d.]+/g)?.map(Number);
    if (rgb && rgb.length >= 3) setScheme((rgb[0]! * 299 + rgb[1]! * 587 + rgb[2]! * 114) / 1000 > 140 ? 'dark' : 'light');
  }, [open, step.at]);
  // Closed, it starts over: the next file is a new one.
  // An import still running when the panel closes must not set a step on the next file's panel.
  const closedCount = useRef(0);
  useEffect(() => { if (!open) { closedCount.current += 1; setStep({ at: 'pick', note: null }); } }, [open]);

  const plan = useMemo(() => (step.at === 'map' && missingFor(step.target, step.mapping) === null ? planImport(step.file.table, step.target, step.mapping) : null), [step]);
  const columns = useMemo(() => (step.at === 'map' ? columnsOf(step.file.table) : []), [step.at === 'map' ? step.file : null]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const sample = store ? isSampleStore(store as LocalStore) : false;
  const run = async () => {
    if (step.at !== 'map' || !plan || step.busy) return;
    if (!store) { setStep({ ...step, note: "Your business's records are not open yet. Try again in a moment." }); return; }
    setStep({ ...step, busy: true, note: null });
    const closedAt = closedCount.current;
    try {
      const result = await writeImport(store, plan, { isSample: sample, fileName: step.file.name });
      refresh();
      onSay?.(result.say);
      if (closedCount.current !== closedAt) return;
      // Morf turns into the first answer the file can give, on the desktop: the panel has nothing more to say. A file
      // that answers nothing by itself (a customer list with no sales yet) stays here and says what comes next.
      const first = step.target === 'sales' && plan.sales.length ? NEXT.sales[0]
        : step.target === 'items' && plan.items.some((i) => i.stocked) ? NEXT.items[0] : undefined;
      if (first && onAsk) { closeImport(); onAsk(first); return; }
      setStep({ at: 'done', target: step.target, say: result.say });
    } catch (e) {
      if (closedCount.current !== closedAt) return;
      setStep({ ...step, busy: false, note: e instanceof Error && e.message === SAMPLE_REFUSAL ? SAMPLE_REFUSAL : `That didn't save: ${(e as Error).message}` });
    }
  };

  return (
    <div className="morf-import" role="presentation" onPointerDown={(e) => { if (e.target === e.currentTarget) closeImport(); }}>
      <div className="morf-import__panel" data-step={step.at} data-mode={scheme} ref={box} role="dialog" aria-modal="true" aria-labelledby="morf-import-title" tabIndex={-1}>
        <header className="morf-import__head">
          <h2 id="morf-import-title">{step.at === 'done' ? 'It is in' : 'Bring in a spreadsheet'}</h2>
          <button type="button" className="morf-import__btn morf-import__close" aria-label="Close" onClick={closeImport}>×</button>
        </header>

        {step.at === 'pick' ? (
          <>
            <button type="button" className="morf-import__drop" data-over={over || undefined} onClick={() => input.current?.click()}>
              <svg className="morf-import__sheet" viewBox="0 0 48 48" aria-hidden="true">
                <rect x="9" y="5" width="30" height="38" rx="6" />
                <path d="M9 17h30M9 27h30M21 17v26" />
                <path className="morf-import__arrow" d="M24 0v11m-4.5-4.5L24 11l4.5-4.5" />
              </svg>
              <strong>Drop your spreadsheet here</strong>
              <span>or choose a file. Excel or CSV.</span>
            </button>
            <input ref={input} type="file" accept=".xlsx,.csv,.tsv,.txt,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void take(file); }} />
            {sample ? <p className="morf-import__note" role="status">{SAMPLE_REFUSAL}</p> : null}
            {step.note ? <p className="morf-import__note" role="alert">{step.note}</p> : null}
            <ul className="morf-import__kinds" aria-label="What SkimpCode can take">
              {KINDS.map((k) => (
                <li key={k.name}>
                  <b>{k.name}</b>
                  <span>{k.gives}</span>
                </li>
              ))}
            </ul>
            <p className="morf-import__hint">An export from Square, Shopify or a CRM works, and so does your own sheet. SkimpCode shows what it found before anything is saved, and the same file twice adds nothing twice.</p>
          </>
        ) : null}

        {step.at === 'map' ? (
          <>
            <div className="morf-import__what" role="group" aria-label="What this file holds">
              <span className="morf-import__hint">This file holds</span>
              {IMPORT_TARGETS.map((t) => (
                <button key={t} type="button" className="morf-import__btn morf-import__quiet" aria-pressed={step.target === t} disabled={step.busy}
                  onClick={() => setStep({ ...step, target: t, mapping: step.file.detected.mappings[t], note: null })}>{TARGET_LABEL[t]}</button>
              ))}
            </div>
            {/* Above the board: what will come in is read before the cables are. */}
            <p className="morf-import__said" role="status" aria-live="polite">{plan ? planLine(plan) : missingFor(step.target, step.mapping)}</p>
            {/* Keyed by what the file holds: a different kind is a different board. */}
            <ImportPatchbay
              key={step.target}
              columns={columns}
              fields={[...fieldsOf(step.target)]}
              value={step.mapping}
              onValueChange={(mapping) => setStep((s) => (s.at === 'map' ? { ...s, mapping, note: null } : s))}
              onConfirm={() => void run()}
              fileName={step.file.name}
              rowCount={step.file.table.rows.length}
              confirmLabel={step.busy ? 'Bringing it in…' : 'Import'}
              rowHeight={40}
            />
            {step.note ? <p className="morf-import__note" role="alert">{step.note}</p> : null}
            <div className="morf-import__actions">
              <button type="button" className="morf-import__btn morf-import__quiet" disabled={step.busy} onClick={() => setStep({ at: 'pick', note: null })}>Another file</button>
            </div>
          </>
        ) : null}

        {step.at === 'done' ? (
          <>
            <p className="morf-import__done" role="status">{step.say}</p>
            <p className="morf-import__hint">{step.target === 'customers'
              ? 'Bring in your sales next, and SkimpCode can say who your best customers are and who has gone quiet.'
              : step.target === 'items' ? 'Add a reorder point to your sheet and SkimpCode can say what is running low.' : 'Ask SkimpCode about them any time.'}</p>
            <div className="morf-import__actions">
              <button type="button" className="morf-import__btn morf-import__quiet" onClick={() => setStep({ at: 'pick', note: null })}>Bring in another</button>
              <button type="button" className="morf-import__btn" onClick={closeImport}>Done</button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
