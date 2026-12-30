/**
 * Closing time: the owner says how the day went ("sold about 40 tacos and a dozen horchatas, ran out of carnitas by 2,
 * Jim owes me 80") and Morf lays it out as lines to check: what sold (with a count to step and the item to pick), what
 * ran out, who owes what, and the words it did not catch, with the day's total from the lines and the owner's own total
 * beside it. Another sentence can be added in the box. Nothing is written until Save; Morf then says the day back.
 *
 * One glass panel over the desktop, in the import panel's look. Opened by words (hear.ts) with what was said.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactElement } from 'react';

import { useLocalStore, useRefreshStore } from '../data/StoreProvider';
import { ymd } from '../answers/sample/plumbline';
import { asName, closingOf, readCatalog, writeClosing, type ClosedDay } from './apply';
import {
  addReport, clientOf, draftFrom, EMPTY_DRAFT, hasLines, itemisedTotal, lineAmount, materialOf, needsOwnPrice, NEW, outNeeds, productOf, saleNeeds, tabNeeds, unfinished, unitPrice, UNSET,
  type Catalog, type Draft, type Need, type OutLine, type SaleLine, type TabLine,
} from './match';
import { parseReport } from './parse';
import { closingLine, dollars } from './say';
import { closeClosing, closingPanel } from './state';
import './closing.css';

export interface ClosingPanelProps {
  /** Says a line over the desktop: Morf's line once the day is saved. */
  onSay?(line: string): void;
}

type Kind = 'sold' | 'out' | 'owes' | 'took' | 'missed';

const NEED_WORDS: Readonly<Record<Exclude<Need, null>, string>> = {
  'how many': 'How many?', 'which one': 'Which one?', 'a price': 'What does one cost?', 'how much': 'How much?', 'a name': 'Their name?',
};

/** A number as typed: "12", "$4.50", "1,200". Empty or not a number is null. */
function typed(raw: string): number | null {
  const v = raw.replace(/[$,\s]/g, '');
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function Stepper({ value, label, onChange }: { value: number | null; label: string; onChange(v: number | null): void }) {
  return (
    <span className="morf-close__step" role="group" aria-label={label}>
      <button type="button" aria-label="One fewer" disabled={!value || value <= 1} onClick={() => onChange(Math.max(1, (value ?? 1) - 1))}>−</button>
      <input inputMode="decimal" value={value ?? ''} placeholder="?" aria-label={label} onChange={(e) => onChange(typed(e.target.value))} />
      <button type="button" aria-label="One more" onClick={() => onChange((value ?? 0) + 1)}>+</button>
    </span>
  );
}

/** A dollar box. Uncontrolled, so "4." can be typed on the way to "4.50". */
function Money({ value, label, onChange }: { value: number | null; label: string; onChange(v: number | null): void }) {
  return (
    <span className="morf-close__money">
      $<input inputMode="decimal" defaultValue={value ?? ''} placeholder="0" aria-label={label} onChange={(e) => onChange(typed(e.target.value))} />
    </span>
  );
}

function Said({ words, need }: { words: string; need: Need }) {
  return (
    <p className="morf-close__said">
      <q>{words}</q>
      {need ? <b>{NEED_WORDS[need]}</b> : null}
    </p>
  );
}

function Remove({ what, onClick }: { what: string; onClick(): void }) {
  return <button type="button" className="morf-close__x" aria-label={`Remove ${what}`} onClick={onClick}>×</button>;
}

export function ClosingPanel({ onSay }: ClosingPanelProps): ReactElement | null {
  const { open, words } = useSyncExternalStore(closingPanel.subscribe, closingPanel.get, closingPanel.get);
  const store = useLocalStore();
  const refresh = useRefreshStore();
  const today = useMemo(() => ymd(new Date()), [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [closed, setClosed] = useState<ClosedDay | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  // Unsaved edits, readable from the Escape listener, which is set up once per opening.
  const unsaved = useRef(false);
  unsaved.current = !done && (hasLines(draft) || text.trim() !== '');
  const leave = () => { if (!unsaved.current || window.confirm('Close without saving today’s numbers?')) closeClosing(); };

  // Opened: the owner's records, then the words that opened it, read against them.
  useEffect(() => {
    if (!open) { setCatalog(null); setClosed(null); setDraft(EMPTY_DRAFT); setText(''); setNote(null); setDone(null); return; }
    if (!store) return;
    let live = true;
    readCatalog(store, today).then(
      (r) => { if (!live) return; setCatalog(r.catalog); setClosed(r.closed); setDraft(words.trim() ? draftFrom(parseReport(words), r.catalog) : EMPTY_DRAFT); },
      (e: unknown) => { if (live) setNote(`SkimpCode couldn't open your records: ${(e as Error).message}`); },
    );
    return () => { live = false; };
  }, [open, store, words, today]);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') leave(); };
    window.addEventListener('keydown', key);
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.focus();
    return () => { window.removeEventListener('keydown', key); before?.focus?.(); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const setLine = <K extends 'sold' | 'out' | 'owes'>(kind: K, key: string, change: Partial<Draft[K][number]>) =>
    setDraft((d) => ({ ...d, [kind]: (d[kind] as readonly { key: string }[]).map((l) => (l.key === key ? { ...l, ...change } : l)) }));
  const remove = (kind: Kind, key: string) => setDraft((d) => ({ ...d, [kind]: (d[kind] as readonly { key: string }[]).filter((l) => l.key !== key) }));

  const add = (e?: FormEvent) => {
    e?.preventDefault();
    if (!catalog || !text.trim()) return;
    setDraft((d) => addReport(d, parseReport(text), catalog));
    setText('');
  };

  const closing = closingOf(draft);
  const left = unfinished(draft);
  const total = itemisedTotal(draft);
  const roughly = draft.sold.some((l) => l.approx && saleNeeds(l) === null);

  const save = async () => {
    if (!closing || !store || busy) return;
    setBusy(true);
    setNote(null);
    try {
      await writeClosing(store, closing, today);
      refresh();
      const line = closingLine(closing);
      onSay?.(line);
      setDone(line);
    } catch (e) {
      setNote(`That didn't save: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const others = <T extends { readonly id: string }>(all: readonly T[], options: readonly T[]) => all.filter((x) => !options.some((o) => o.id === x.id));

  const saleRow = (line: SaleLine) => {
    const product = productOf(line);
    const amount = saleNeeds(line) === null ? lineAmount(line) : null;
    const per = line.unit && needsOwnPrice(line) && line.pick !== NEW ? `per ${line.unit}` : 'each';
    return (
      <li key={line.key} className="morf-close__line">
        <div className="morf-close__row">
          <select className="morf-close__pick" value={line.pick} aria-label={`Which item: ${line.item}`} onChange={(e) => setLine('sold', line.key, { pick: e.target.value })}>
            {line.pick === UNSET ? <option value={UNSET}>Which one?</option> : null}
            {line.options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value={NEW}>New item: {asName(line.item)}</option>
            {catalog && others(catalog.products, line.options).length ? (
              <optgroup label="Everything else">{others(catalog.products, line.options).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
            ) : null}
          </select>
          <Stepper value={line.quantity} label={`How many ${line.item}`} onChange={(quantity) => setLine('sold', line.key, { quantity, approx: false })} />
          {line.approx ? <span className="morf-close__about">about</span> : null}
          {needsOwnPrice(line)
            ? <Money key={`${line.key}:${line.pick}`} value={line.price} label={`Price ${per}`} onChange={(price) => setLine('sold', line.key, { price })} />
            : <span className="morf-close__price">× {product && unitPrice(line) !== null ? dollars(unitPrice(line)!) : '—'}</span>}
          <span className="morf-close__amount">{amount === null ? '—' : dollars(amount)}</span>
          <Remove what={line.item} onClick={() => remove('sold', line.key)} />
        </div>
        <Said words={line.said} need={saleNeeds(line)} />
      </li>
    );
  };

  const outRow = (line: OutLine) => {
    const material = materialOf(line);
    return (
      <li key={line.key} className="morf-close__line">
        <div className="morf-close__row">
          <span className="morf-close__name">{asName(line.item)}{line.when ? <small> {line.when}</small> : null}</span>
          <select className="morf-close__pick" value={line.pick} aria-label={`Stock for ${line.item}`} onChange={(e) => setLine('out', line.key, { pick: e.target.value })}>
            {line.pick === UNSET ? <option value={UNSET}>Which one?</option> : null}
            {line.options.map((m) => <option key={m.id} value={m.id}>{m.name}: count to 0</option>)}
            <option value={NEW}>Not in my stock list</option>
            {catalog && others(catalog.materials, line.options).length ? (
              <optgroup label="Other stock">{others(catalog.materials, line.options).map((m) => <option key={m.id} value={m.id}>{m.name}: count to 0</option>)}</optgroup>
            ) : null}
          </select>
          <Remove what={line.item} onClick={() => remove('out', line.key)} />
        </div>
        <Said words={line.said} need={outNeeds(line)} />
        {material?.onHand ? <p className="morf-close__hint">SkimpCode has {material.onHand.toLocaleString('en-US')} on hand now.</p> : null}
      </li>
    );
  };

  const tabRow = (line: TabLine) => {
    const client = clientOf(line);
    return (
      <li key={line.key} className="morf-close__line">
        <div className="morf-close__row">
          <select className="morf-close__pick" value={line.pick} aria-label={`Who: ${line.person}`} onChange={(e) => setLine('owes', line.key, { pick: e.target.value })}>
            {line.pick === UNSET ? <option value={UNSET}>Which one?</option> : null}
            {line.options.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value={NEW}>New customer</option>
          </select>
          {line.pick === NEW
            ? <input className="morf-close__who" value={line.name} aria-label="New customer's name" onChange={(e) => setLine('owes', line.key, { name: e.target.value })} />
            : null}
          <span className="morf-close__owes">owes</span>
          <Money value={line.amount} label={`What ${line.person} owes`} onChange={(amount) => setLine('owes', line.key, { amount, approx: false })} />
          {line.approx ? <span className="morf-close__about">about</span> : null}
          <Remove what={line.person} onClick={() => remove('owes', line.key)} />
        </div>
        <Said words={line.said} need={tabNeeds(line)} />
        {client && client.owed > 0 ? <p className="morf-close__hint">{client.name} already owes {dollars(client.owed)} from before. Saving adds this as well.</p> : null}
      </li>
    );
  };

  return (
    <div className="morf-close" role="presentation" onPointerDown={(e) => { if (e.target === e.currentTarget) leave(); }}>
      <div className="morf-close__panel" ref={box} role="dialog" aria-modal="true" aria-labelledby="morf-close-title" tabIndex={-1}>
        <header className="morf-close__head">
          <h2 id="morf-close-title">{done ? 'The day is saved' : 'Closing time'}</h2>
          <button type="button" className="morf-close__btn morf-close__close" aria-label="Close" onClick={leave}>×</button>
        </header>

        {done ? (
          <>
            <p className="morf-close__done" role="status">{done}</p>
            <div className="morf-close__actions"><button type="button" className="morf-close__btn" onClick={closeClosing}>Done</button></div>
          </>
        ) : !catalog ? (
          <p className="morf-close__hint" role="status">{note ?? 'Opening your records…'}</p>
        ) : (
          <>
            {!hasLines(draft) && !draft.missed.length && !draft.took.length
              ? <p className="morf-close__hint">Tell SkimpCode how the day went: what sold, what ran out, and who owes you. SkimpCode shows it here before anything is saved.</p>
              : null}

            {draft.sold.length ? (
              <section aria-label="Sold">
                <h3>Sold</h3>
                <ul>{draft.sold.map(saleRow)}</ul>
              </section>
            ) : null}
            {draft.out.length ? (
              <section aria-label="Ran out">
                <h3>Ran out</h3>
                <ul>{draft.out.map(outRow)}</ul>
              </section>
            ) : null}
            {draft.owes.length ? (
              <section aria-label="Owed">
                <h3>Owes you</h3>
                <ul>{draft.owes.map(tabRow)}</ul>
              </section>
            ) : null}
            {draft.missed.length ? (
              <section aria-label="Didn't catch">
                <h3>Didn't catch</h3>
                <ul>
                  {draft.missed.map((m) => (
                    <li key={m.key} className="morf-close__row morf-close__missed"><q>{m.said}</q><Remove what={`"${m.said}"`} onClick={() => remove('missed', m.key)} /></li>
                  ))}
                </ul>
                <p className="morf-close__hint">Say it another way in the box below and SkimpCode adds it.</p>
              </section>
            ) : null}

            {draft.sold.length || draft.took.length ? (
              <div className="morf-close__totals" role="status" aria-live="polite">
                {draft.sold.length ? <span><small>Sold today</small><strong>{roughly ? 'about ' : ''}{dollars(total)}</strong></span> : null}
                {draft.took.map((t) => (
                  <span key={t.key} className="morf-close__took">
                    <small>You said{t.label ? `, ${t.label}` : ''}</small>
                    <strong>{t.approx ? 'about ' : ''}{dollars(t.amount)}<Remove what={`what you said, ${dollars(t.amount)}`} onClick={() => remove('took', t.key)} /></strong>
                  </span>
                ))}
              </div>
            ) : null}
            {closed && draft.sold.length ? <p className="morf-close__hint">Today already has {dollars(closed.total)} saved from an earlier report. Saving puts this in its place.</p> : null}

            <form className="morf-close__add" onSubmit={add}>
              <textarea
                rows={2} value={text} aria-label="Tell SkimpCode about the day"
                placeholder={hasLines(draft) ? 'Add another sentence…' : 'Sold about 40 tacos and a dozen horchatas, ran out of carnitas by 2, Jim owes me 80.'}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); } }}
              />
              <button type="submit" className="morf-close__btn morf-close__quiet" disabled={!text.trim()}>Add</button>
            </form>

            {note ? <p className="morf-close__note" role="alert">{note}</p> : null}
            <div className="morf-close__actions">
              {left ? <span className="morf-close__hint">{left === 1 ? '1 line needs' : `${left} lines need`} an answer before saving.</span> : null}
              <button type="button" className="morf-close__btn" disabled={!closing || !hasLines(draft) || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save the day'}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
