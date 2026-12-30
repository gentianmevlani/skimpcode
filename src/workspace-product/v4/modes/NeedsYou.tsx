import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { holdOrder, type AttentionItem } from '../../../../shared/attention';
import type { NightView } from '../../../../shared/night-shift';
import type { V4Ctx } from '../model';
import { Icon } from '../ui';
import { ApprovalCard } from '../work';
import { showItem, type Attention } from './attention';

/** Command's right pane: every decision that is waiting, in one place, then what Night Shift does next. */
export function NeedsYou({ ctx, attention, night, drawer, close }: {
  readonly ctx: V4Ctx;
  readonly attention: Attention;
  readonly night: NightView | null;
  /** On a narrow window the pane opens over the conversation. */
  readonly drawer: boolean;
  readonly close: () => void;
}) {
  const { snap } = ctx;
  const { items, dismiss, restore } = attention;
  const pane = useRef<HTMLElement>(null);
  const [over, setOver] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const leaving = useRef<number | null>(null);

  // An answered card keeps its place until the pointer or the keyboard has left the pane, so the next card's button
  // never lands under a second click.
  const open = items.filter((i) => !i.later);
  const later = items.filter((i) => i.later);
  const last = useRef<readonly AttentionItem[]>([]);
  const heights = useRef(new Map<string, number>());
  const cards = holdOrder(last.current.map((c) => c.id), open.map((i) => i.id), over || keyboard)
    .map((id) => open.find((i) => i.id === id) ?? last.current.find((i) => i.id === id)!);
  const first = cards.find((c) => open.includes(c))?.id;
  const waiting = cards.length > 0 || later.length > 0;

  useLayoutEffect(() => {
    last.current = cards;
    heights.current = new Map([...heights.current].filter(([id]) => cards.some((c) => c.id === id)));
    for (const el of pane.current?.querySelectorAll<HTMLElement>('[data-need]') ?? []) heights.current.set(el.dataset.need!, el.offsetHeight);
    // The button that had the keyboard is gone: keep it on the answer, which is not itself a button.
    if (keyboard && document.activeElement === document.body) pane.current?.querySelector<HTMLElement>('.need-done')?.focus();
  });

  useEffect(() => { if (drawer && !waiting) close(); }, [drawer, waiting, close]);
  useEffect(() => { if (drawer) pane.current?.querySelector<HTMLElement>('.need-head button')?.focus(); }, [drawer]);
  useEffect(() => { if (!waiting) { setOver(false); setKeyboard(false); } }, [waiting]);
  useEffect(() => {
    if (!keyboard) return undefined;
    const elsewhere = (e: PointerEvent) => { if (!pane.current?.contains(e.target as Node)) setKeyboard(false); };
    document.addEventListener('pointerdown', elsewhere);
    return () => document.removeEventListener('pointerdown', elsewhere);
  }, [keyboard]);

  // The conversation slides to its new place as one picture; its text is laid out once.
  const docked = waiting && !drawer;
  const was = useRef(docked);
  useLayoutEffect(() => {
    if (was.current === docked) return;
    was.current = docked;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.querySelector('.v4-reduce-motion')) return;
    document.querySelector('.v4-work-host .chat-panes')?.animate?.(
      [{ transform: `translateX(${docked ? 170 : -170}px)` }, { transform: 'none' }],
      { duration: 240, easing: 'cubic-bezier(.32,.72,0,1)' });
  }, [docked]);

  if (!waiting) return null;

  const show = async (item: AttentionItem) => { await showItem(ctx, item); if (drawer) close(); };
  const outcome = (item: AttentionItem): string => {
    if (later.some((i) => i.id === item.id)) return 'Moved to Later';
    if (item.source !== 'approval') return 'Cleared';
    const status = snap.approvalHistory.find((a) => a.approvalId === item.target.approvalId)?.status;
    return status === 'APPROVED' ? 'Approved' : status === 'REJECTED' ? 'Denied' : status === 'EXPIRED' ? 'Expired' : 'Answered';
  };
  const gone = cards.filter((c) => !open.includes(c));

  return (
    <aside
      ref={pane}
      className={`need-pane${drawer ? ' is-drawer' : ''}`}
      aria-label="Needs you"
      onPointerEnter={() => { if (leaving.current) clearTimeout(leaving.current); setOver(true); }}
      onPointerLeave={() => { leaving.current = window.setTimeout(() => setOver(false), 600); }}
      onFocus={(e) => { if ((e.target as HTMLElement).matches(':focus-visible')) setKeyboard(true); }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setKeyboard(false); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && drawer) { e.preventDefault(); e.stopPropagation(); close(); } }}
    >
      {cards.length || drawer ? (
        <div className="need-head">
          <h2>Needs you</h2>
          {drawer ? <button type="button" className="icon-btn" aria-label="Close" onClick={close}><Icon name="x" /></button> : null}
        </div>
      ) : null}
      {cards.map((item) => open.includes(item) ? (
        <article key={item.id} data-need={item.id} className={`need-card${item.id === first ? ' is-first' : ''}`}>
          {item.source === 'approval' ? (
            <>
              {item.detail ? <button type="button" className="need-link" title="Open the conversation" onClick={() => void show(item)}>{item.detail}</button> : null}
              <ApprovalCard ctx={ctx} approvalId={item.target.approvalId!} />
              <button type="button" className="need-later" onClick={() => dismiss(item.id)}>Not now</button>
            </>
          ) : (
            <>
              <h3>{item.title}</h3>
              <p>{item.detail}</p>
              <div className="need-actions">
                <button type="button" className="btn small" onClick={() => void show(item)}>{item.source === 'night' ? 'Open Night Shift' : 'Open conversation'}</button>
                <button type="button" className="need-later" onClick={() => dismiss(item.id)}>Dismiss</button>
              </div>
            </>
          )}
        </article>
      ) : (
        <div key={item.id} className="need-card need-done" tabIndex={-1} style={{ minHeight: heights.current.get(item.id) }}>
          <Icon name="check" />{outcome(item)}
        </div>
      ))}
      {later.length ? (
        <section>
          <h2>Later</h2>
          {later.map((item) => (
            <button type="button" className="need-row" key={item.id} onClick={() => restore(item.id)}>
              <span>{item.title}</span><span>Answer</span>
            </button>
          ))}
        </section>
      ) : null}
      {night?.pins.length ? (
        <section>
          <h2>Up next</h2>
          {night.pins.slice(0, 3).map((pin) => (
            <button type="button" className="need-row" key={pin.id} title={pin.text} onClick={() => ctx.go('night')}>
              <span>{pin.text}</span><span>{night.settings.nightly ? night.settings.startAt : 'Night Shift'}</span>
            </button>
          ))}
        </section>
      ) : null}
      <span className="need-live" role="status">{gone.length ? `${outcome(gone.at(-1)!)}: ${gone.at(-1)!.title}` : ''}</span>
    </aside>
  );
}
