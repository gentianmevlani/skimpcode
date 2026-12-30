/**
 * The card for work that is done and not billed, and for the invoice Morf prepared from it. It sits bottom-right over the desktop and waits like a
 * widget, one card at a time. Every step is one owner tap; Morf only opens the email in the owner's own Mail and never sends it. It is not in
 * DayToolLayers' UP list on purpose: a card appearing must never pull Morf's window in front of the owner's apps.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';

import type { Proof } from '../answers/proof';
import { ProofView } from '../answers/components/ProofView';
import { bridgeAuthorizer } from '../data/bridge-authorizer';
import type { EntityWriteSchema } from '../data/entity-schema';
import { createLocalWriter } from '../data/local-writer';
import { useLocalStore, useRefreshStore, useStoreRevision } from '../data/StoreProvider';
import { useSpeakOnce } from '../talk/morf-speaker';
import { cardButtons, cardLine, cardTitle, type ButtonId } from './card-model';
import { loadBillingViews, proofFor, runBillingStep, type BillingStep, type BillingView } from './controller';
import { dollars } from './invoice-draft';
import { billingTimeline } from './timeline';
import type { InvoiceLine } from './types';
import { useBoardScope } from '../desktop-canvas/use-board-scope';
import { CANVAS_HIT_ATTR } from '../desktop-canvas/use-click-through';
import { CloseForToday, usePutAway } from '../day-tools/put-away';
import './billing.css';
import { requestNativeInvoiceReview } from '../invoices/model';

export interface BillingCardProps {
  view: BillingView;
  /** 0-based place in the waiting list, and how many wait. */
  index: number;
  count: number;
  lines: readonly InvoiceLine[];
  /** Plain sentences: what the records lack, and how a figure was chosen. */
  missing: readonly string[];
  notes: readonly string[];
  /** What happened on this customer's bills, newest first (invoice cards only). */
  timeline: readonly string[];
  busy: boolean;
  error: string | null;
  onButton(id: ButtonId): void;
  /** The card came up by itself over the desktop: it can be put away. Left out where the owner opened it (a job's Invoice stage). */
  onClose?(): void;
}

export function BillingCard(p: BillingCardProps): ReactElement {
  const title = cardTitle(p.view, p.index, p.count);
  return (
    <section className="morf-bill__card" aria-label={title}>
      {p.onClose ? <CloseForToday onClose={p.onClose} what={title} /> : null}
      <h2 className="morf-bill__title">{title}</h2>
      <p className="morf-bill__status">{cardLine(p.view)}</p>
      {p.lines.length > 0 ? (
        <dl className="morf-bill__lines">
          {p.lines.map((l, i) => (
            <div key={`${l.id ?? l.label}:${i}`} className="morf-bill__row">
              <dt>{l.label}</dt>
              <dd>{l.cents === null ? 'Missing' : dollars(l.cents)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {p.missing.map((m) => <p key={m} className="morf-bill__note">{m}</p>)}
      {p.notes.map((n) => <p key={n} className="morf-bill__note">{n}</p>)}
      {p.view.kind === 'action' && p.timeline.length > 0 ? (
        <div className="morf-bill__history">
          <h3 className="morf-bill__sub">What happened</h3>
          <ul className="morf-bill__list">{p.timeline.slice(0, 4).map((t, i) => <li key={`${i}:${t}`}>{t}</li>)}</ul>
        </div>
      ) : null}
      {p.error ? <p className="morf-bill__error" role="alert">{p.error}</p> : null}
      <div className="morf-bill__actions">
        {cardButtons(p.view).map((b) => (
          <button key={b.id} type="button" className={`morf-bill__btn${b.primary ? ' morf-bill__btn--primary' : ''}`} disabled={p.busy} onClick={() => p.onButton(b.id)}>{b.label}</button>
        ))}
      </div>
    </section>
  );
}

/** The write allowlist, read lazily from the store plan (keeps PGlite and the plan out of the first paint). */
let schemaCache: Map<string, EntityWriteSchema> | null = null;
async function writeSchema(): Promise<Map<string, EntityWriteSchema>> {
  if (!schemaCache) {
    const { entitySchemaFromPlan, loadBundledPlan } = await import('../data/store-plan');
    schemaCache = entitySchemaFromPlan(await loadBundledPlan());
  }
  return schemaCache;
}

const viewKey = (v: BillingView): string => (v.kind === 'action' ? `a:${v.action.id}:${v.action.state}` : `f:${v.item.project.id}:${v.item.kind}:${v.item.cover}`);
const STEPS: readonly BillingStep[] = ['prepare', 'approve', 'mail', 'sent', 'paid'];
const isStep = (id: ButtonId): id is BillingStep => (STEPS as readonly string[]).includes(id);

const projectOf = (v: BillingView): string => (v.kind === 'action' ? v.action.projectId : v.item.project.id);

/**
 * The billing loop for the owner's taps, as one hook so every place that bills goes the same way (owner, 2026-11-14: "merge the approval and
 * billing loop paths"): the desktop's card, and a job's Invoice stage, which passes its job so only that job's bill is shown.
 */
export function useBilling(onSay: (line: string) => void, projectId?: string, onStep?: (step: BillingStep) => void, /** Cards put away for now, by key (the desktop's layer). */ hidden?: (key: string) => boolean) {
  const store = useLocalStore();
  const revision = useStoreRevision();
  const refresh = useRefreshStore();
  const [found, setViews] = useState<readonly BillingView[]>([]);
  const views = hidden ? found.filter((v) => !hidden(viewKey(v))) : found;
  const [tick, setTick] = useState(0);
  const [timeline, setTimeline] = useState<readonly string[]>([]);
  const [proof, setProof] = useState<Proof | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = views[0];
  const firstKey = first ? viewKey(first) : null;
  const storeRef = useRef(store);
  storeRef.current = store;

  useEffect(() => {
    if (!store) { setViews([]); return undefined; }
    let live = true;
    loadBillingViews(store, new Date()).then((v) => { if (live) setViews(projectId ? v.filter((x) => projectOf(x) === projectId) : v); }, () => { if (live) setViews([]); });
    return () => { live = false; };
  }, [store, revision, tick, projectId]);

  // The records view and any old error belong to one card; a new card starts clean.
  useEffect(() => { setProof(null); setError(null); }, [firstKey]);

  const clientId = first?.kind === 'action' ? first.action.clientId : null;
  useEffect(() => {
    setTimeline([]);
    if (!store || !clientId) return undefined;
    let live = true;
    billingTimeline(store, clientId).then((t) => { if (live) setTimeline(t.map((e) => e.words)); }, () => undefined);
    return () => { live = false; };
  }, [store, clientId, revision, firstKey]);

  const onButton = useCallback(async (id: ButtonId) => {
    const s = storeRef.current;
    if (!s || !first || busy) return;
    if (id === 'records') {
      // A proof that cannot be worked out says so; a button that does nothing would look broken.
      const shown = await proofFor(s, first, new Date());
      setProof(shown);
      setError(shown ? null : 'SkimpCode couldn’t show the records. Try again.');
      return;
    }
    if (!isStep(id)) return;
    setBusy(true);
    setError(null);
    try {
      const write = createLocalWriter(s, await writeSchema(), bridgeAuthorizer());
      const openMail = typeof window === 'undefined' ? undefined : window.morfBillingMail?.open.bind(window.morfBillingMail);
      const res = await runBillingStep(s, { write, openMail }, first, id, new Date());
      if (res.say) onSay(res.say);
      if (res.invoices) requestNativeInvoiceReview();
      if (res.ok) onStep?.(id);
      setError(res.error);
      refresh();
      setTick((t) => t + 1);
    } catch {
      // A failed setup (the write allowlist or the store plan would not load) reads the same as a failed save.
      setError('SkimpCode couldn’t save that. Try again.');
    } finally {
      setBusy(false);
    }
  }, [first, busy, onSay, onStep, refresh]);

  // A bill waiting that Morf found is said when its card appears (once per card). The steps after it are the owner's taps, and
  // each says its own result through onSay, so a card moving on is not said twice.
  useSpeakOnce(store && first?.kind === 'found' ? cardLine(first) : null, `billing:${firstKey}`);
  return { store, first, firstKey, count: views.length, timeline, proof, closeProof: () => setProof(null), busy, error, onButton };
}

/** The card for the first bill waiting (or its records), or `empty` when nothing is waiting. */
export function BillingPanel({ onSay, projectId, onStep, empty = null, hidden, onClose }: { onSay(line: string): void; projectId?: string; onStep?: (step: BillingStep) => void; empty?: ReactElement | null; /** The desktop's layer: cards put away, and putting the one showing away. */ hidden?: (key: string) => boolean; onClose?: (key: string) => void }): ReactElement | null {
  const b = useBilling(onSay, projectId, onStep, hidden);
  const key = b.firstKey;
  if (!b.store || !b.first) return empty;
  const invoice = b.first.kind === 'found' ? b.first.invoice : b.first.action.draft;
  return b.proof ? (
    <div className="morf-bill__card">
      <ProofView proof={b.proof} store={b.store} place="mac" onBack={b.closeProof} />
    </div>
  ) : (
    <BillingCard
      view={b.first} index={0} count={b.count} lines={invoice.lines} missing={invoice.missing} notes={invoice.notes}
      timeline={b.timeline} busy={b.busy} error={b.error} onButton={(id) => void b.onButton(id)}
      onClose={onClose && key ? () => onClose(key) : undefined}
    />
  );
}

export function BillingLayer({ onSay }: { onSay(line: string): void }): ReactElement | null {
  // It came up by itself, so it can be put away: off the screen now, back tomorrow, and still on its job's Invoice stage.
  const scope = useBoardScope();
  const away = usePutAway();
  const keyOf = (card: string) => `billing:${scope}:${card}`;
  const panel = <BillingPanel onSay={onSay} hidden={(card) => away.isAway(keyOf(card))} onClose={(card) => away.put(keyOf(card))} />;
  return (
    // The canvas window lets clicks fall through except over marked areas: without the mark a real mouse never reaches this card.
    <div className="morf-bill" {...{ [CANVAS_HIT_ATTR]: '' }}>{panel}</div>
  );
}
