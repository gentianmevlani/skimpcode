import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { InventoryItem, InventoryState, InventoryTool } from '../../data/inventory-tool';
import type { InventoryPlanAnswer, InventoryPlanRequest, InventoryProposal } from '../../../shared/inventory-agent';
import { centsToMajor, majorToCents } from '../../data/money';
import { useRefreshStore } from '../../data/StoreProvider';
import type { ExtrasRun } from './ExtrasToolView';
import './extras-tool.css';
import './inventory-tool.css';

export interface InventoryToolViewProps {
  state: InventoryState; tool: InventoryTool; busy: boolean; run: ExtrasRun;
  planner?: (ask: InventoryPlanRequest) => Promise<InventoryPlanAnswer>;
  command?: { id: string; text: string } | null;
}
type Field = { key: string; label: string; initial?: string; optional?: boolean; options?: { id: string; name: string }[] };
type ActionProposal = Exclude<InventoryProposal, { kind: 'open' | 'clarify' }>;
const evidenceField: Field = { key: 'reference', label: 'Evidence reference' };
const quantityField: Field = { key: 'quantity', label: 'Quantity' };
const LABELS = { receive: 'Record stock receipt', reserve: 'Reserve stock', consume: 'Record used stock', release: 'Release reserved stock', return: 'Record stock return', count: 'Record physical count' } as const;

/** Stock controls and reviewed agent proposals share the exact same deterministic operation module. */
export function InventoryToolView({ state, tool, busy, run, planner, command }: InventoryToolViewProps) {
  const [live, setLive] = useState(state), [notice, setNotice] = useState(''), [question, setQuestion] = useState('');
  const [proposal, setProposal] = useState<{ action: ActionProposal; model: string; requestId: string } | null>(null);
  const refresh = useRefreshStore(), seen = useRef<string | null>(null);
  useEffect(() => { setLive(state); }, [state]);
  const perform = async (action: () => Promise<unknown>, summary: string) => {
    const success = await run(async () => { await action(); setLive(await tool.read()); refresh(); }, summary);
    if (success) setNotice(summary);
    return success;
  };
  const plan = async (utterance: string) => {
    if (!utterance.trim() || busy) return;
    setProposal(null); setNotice('');
    await run(async () => {
      if (!planner) throw new Error('Agent interpretation needs a selected SkimpCode connection. Inventory controls still work.');
      const answer = await planner({ utterance,
        items: live.items.map((item) => ({ id: item.id, name: item.name, unit: item.unit, available: item.available, fingerprint: item.fingerprint, canMove: item.tracked && !item.reason, canCount: item.tracked && !item.reason?.startsWith('The declared unit changed') })),
        jobs: live.jobs.map((job) => ({ id: job.id, name: job.name })),
        reservations: live.reservations.filter((row) => row.remaining !== '0').map((row) => ({ id: row.id, materialId: row.materialId, projectId: row.projectId, remaining: row.remaining, fingerprint: row.fingerprint })),
        consumptions: live.consumptions.filter((row) => row.returnable !== '0').map((row) => ({ id: row.id, materialId: row.materialId, returnable: row.returnable, fingerprint: row.fingerprint })),
      });
      if (!answer.ok) throw new Error(answer.error);
      if (answer.proposal.kind === 'clarify') setNotice(answer.proposal.message);
      else if (answer.proposal.kind === 'open') setNotice('Inventory is showing current stock and job reservations.');
      else setProposal({ action: answer.proposal, model: answer.model, requestId: crypto.randomUUID() });
    }, '');
  };
  useEffect(() => { if (command && command.id !== seen.current) { seen.current = command.id; void plan(command.text); } }, [command?.id]);
  const applyProposal = async () => {
    if (!proposal) return;
    const { action, requestId } = proposal, input = { quantity: action.quantity, evidenceReference: action.evidenceReference };
    const mutation = () => {
      if (action.kind === 'reserve') return tool.reserveStock(action.materialId, { ...input, projectId: action.projectId }, requestId, action.fingerprint);
      if (action.kind === 'receive') return tool.receiveStock(action.materialId, input, requestId, action.fingerprint);
      if (action.kind === 'count') return tool.countStock(action.materialId, input, requestId, action.fingerprint);
      if (action.kind === 'consume') return tool.consumeReservation(action.reservationId, input, requestId, action.fingerprint);
      if (action.kind === 'release') return tool.releaseReservation(action.reservationId, input, requestId, action.fingerprint);
      return tool.returnStock(action.consumptionId, input, requestId, action.fingerprint);
    };
    if (await perform(mutation, 'Inventory change recorded with its evidence.')) setProposal(null);
  };
  let proposalMaterialId: string | undefined;
  const proposed = proposal?.action;
  if (proposed) {
    if ('materialId' in proposed) proposalMaterialId = proposed.materialId;
    else if ('reservationId' in proposed) { const id = proposed.reservationId; proposalMaterialId = live.reservations.find((row) => row.id === id)?.materialId; }
    else { const id = proposed.consumptionId; proposalMaterialId = live.consumptions.find((row) => row.id === id)?.materialId; }
  }
  const proposalMaterial = live.items.find((item) => item.id === proposalMaterialId);
  const proposalJobId = proposed?.kind === 'reserve' ? proposed.projectId : undefined;
  return <section className="extras inventory" aria-label="Inventory">
    <header className="extras__header"><div><p className="extras__eyebrow">Your tools</p><h1>Inventory</h1><p>Know what is on hand, held for a job, used, and returned.</p></div>
      {live.kept ? <span className="extras__saved">Kept in Your tools</span> : <button type="button" className="morf__btn morf__btn--primary" disabled={busy} onClick={() => void perform(() => tool.keep(crypto.randomUUID()), 'Inventory kept in Your tools.')}>Keep doing it this way</button>}
    </header>
    <div className="extras__source"><p className="extras__quiet">Business records on this Mac · Checked <time dateTime={live.checkedAt}>{new Date(live.checkedAt).toLocaleTimeString()}</time></p><button type="button" className="morf__btn" disabled={busy} onClick={() => void perform(async () => undefined, 'Inventory refreshed from current business records.')}>Refresh inventory</button></div>
    {notice ? <p role="status">{notice}</p> : null}
    <form className="inventory__ask" onSubmit={(event) => { event.preventDefault(); const said = question; setQuestion(''); void plan(said); }}>
      <label>Ask about this inventory<input aria-label="Ask about inventory" value={question} maxLength={2000} disabled={busy} onChange={(event) => setQuestion(event.target.value)} /></label><button type="submit" className="morf__btn" disabled={busy || !question.trim()}>Review agent proposal</button>
    </form>
    {proposal ? <section className="extras__proposal" aria-label="Inventory proposal">
      <h2>{LABELS[proposal.action.kind]}</h2><p>{proposalMaterial?.name ?? 'Stock identity needs review'} · {proposal.action.quantity} {proposalMaterial?.unit}</p>
      {proposalJobId ? <p>Job: {live.jobs.find((job) => job.id === proposalJobId)?.name}</p> : null}
      <p>Evidence: {proposal.action.evidenceReference}</p><p>Proposed by {proposal.model}. No stock has changed. Current quantities and your authority will be checked again.</p>
      <button type="button" className="morf__btn morf__btn--primary" disabled={busy} onClick={() => void applyProposal()}>Apply inventory proposal</button><button type="button" className="morf__btn" disabled={busy} onClick={() => setProposal(null)}>Cancel proposal</button>
    </section> : null}
    {!live.items.length ? <p className="extras__empty">No materials recorded yet. Add a material and its evidenced opening count below.</p> : null}
    <div className="inventory__stock">{live.items.map((item) => <section className="extras__panel" key={item.id} aria-label={`Stock ${item.name}`} data-inventory-fingerprint={item.fingerprint}>
      <div className="extras__itemtitle"><h2>{item.name}</h2>{item.sku ? <span className="extras__quiet">{item.sku}</span> : null}</div>
      <dl className="inventory__counts"><div><dt>On hand</dt><dd>{item.onHand ?? 'Needs count'}</dd></div><div><dt>Reserved</dt><dd>{item.reserved}</dd></div><div><dt>Available</dt><dd>{item.available ?? 'Needs opening count'}</dd></div></dl>
      <p className="extras__quiet">Unit: {item.unit || 'Needs declaration'}{item.unitCostCents !== null ? ` · Unit cost ${centsToMajor(item.unitCostCents)} ${item.currency}` : ''}</p>
      {item.reason ? <p className="inventory__review">{item.reason}</p> : null}
      {item.needsReorder ? <p>Available stock is at or below the reorder point ({item.reorderPoint} {item.unit}). Nothing has been ordered.</p> : null}
      <StockControls item={item} jobs={live.jobs} tool={tool} busy={busy} perform={perform} />
      <details><summary>Stock history for {item.name}</summary><ol>{live.history.filter((entry) => entry.materialId === item.id).map((entry) => <li key={entry.id}>{entry.kind.replaceAll('-', ' ')} · {entry.quantity} {item.unit}<br />{entry.evidenceReference}<br /><time dateTime={entry.recordedAt}>{new Date(entry.recordedAt).toLocaleString()}</time></li>)}</ol></details>
    </section>)}</div>
    <details className="extras__panel"><summary>Add material</summary><ActionForm label="Create material" busy={busy} fields={[{ key: 'name', label: 'Material name' }, { key: 'sku', label: 'SKU', optional: true }, { key: 'unit', label: 'Stock unit' }, { key: 'quantity', label: 'Opening quantity' }, { key: 'cost', label: 'Unit cost in USD', optional: true }, evidenceField]} action={(values, key) => perform(() => tool.createMaterial({ name: values.name!, sku: values.sku, unit: values.unit!, openingQuantity: values.quantity!, evidenceReference: values.reference!, ...(values.cost ? { unitCostCents: majorToCents(values.cost) } : {}) }, key), 'Material and evidenced opening count recorded.')} /></details>
    <section className="extras__panel"><h2>Job reservations</h2>{!live.reservations.length ? <p className="extras__quiet">No stock reserved for jobs.</p> : live.reservations.map((reservation) => <article className="extras__item" key={reservation.id}>
      <h3>{live.items.find((item) => item.id === reservation.materialId)?.name} · {reservation.job}</h3><p>{reservation.remaining} remaining · {reservation.consumed} used · {reservation.released} released</p><p className="extras__quiet">Pick evidence: {reservation.evidenceReference}</p>
      {reservation.remaining !== '0' ? <div className="inventory__actions"><details><summary>Record use for {reservation.job}</summary><ActionForm label="Record used stock" busy={busy} contextKey={reservation.fingerprint} fields={[quantityField, evidenceField]} action={(values, key) => perform(() => tool.consumeReservation(reservation.id, { quantity: values.quantity!, evidenceReference: values.reference! }, key, reservation.fingerprint), 'Used stock recorded against the original reservation.')} /></details><details><summary>Release stock for {reservation.job}</summary><ActionForm label="Release reserved stock" busy={busy} contextKey={reservation.fingerprint} fields={[quantityField, evidenceField]} action={(values, key) => perform(() => tool.releaseReservation(reservation.id, { quantity: values.quantity!, evidenceReference: values.reference! }, key, reservation.fingerprint), 'Unused reservation released. Physical stock unchanged.')} /></details></div> : null}
    </article>)}</section>
    <section className="extras__panel"><h2>Consumed stock and returns</h2>{!live.consumptions.length ? <p className="extras__quiet">No stock consumption recorded.</p> : live.consumptions.map((consumption) => <article className="extras__item" key={consumption.id}>
      <h3>{live.items.find((item) => item.id === consumption.materialId)?.name} · {consumption.job}</h3><p>Used {consumption.quantity} · Still returnable <span data-inventory-returnable={consumption.id}>{consumption.returnable}</span></p><p className="extras__quiet">Usage evidence: {consumption.evidenceReference}</p>
      {consumption.returnable !== '0' ? <details><summary>Return stock from {consumption.job}</summary><ActionForm label="Record stock return" busy={busy} contextKey={consumption.fingerprint} fields={[quantityField, evidenceField]} action={(values, key) => perform(() => tool.returnStock(consumption.id, { quantity: values.quantity!, evidenceReference: values.reference! }, key, consumption.fingerprint), 'Returned stock recorded against its original consumption.')} /></details> : null}
    </article>)}</section>
  </section>;
}

function StockControls({ item, jobs, tool, busy, perform }: { item: InventoryItem; jobs: InventoryState['jobs']; tool: InventoryTool; busy: boolean; perform: (action: () => Promise<unknown>, summary: string) => Promise<boolean> }) {
  if (!item.tracked) return <details><summary>Establish opening count for {item.name}</summary><ActionForm label="Establish opening count" busy={busy} contextKey={item.fingerprint} fields={[{ key: 'unit', label: 'Stock unit', initial: item.unit }, { key: 'quantity', label: 'Opening quantity', initial: item.onHand ?? '' }, evidenceField]} action={(values, key) => perform(() => tool.adoptStock(item.id, { quantity: values.quantity!, unit: values.unit!, evidenceReference: values.reference! }, key, item.fingerprint), 'Opening count and declared unit recorded with evidence.')} /></details>;
  return <div className="inventory__actions">
    {!item.reason ? <><details><summary>Receive stock for {item.name}</summary><ActionForm label="Record stock receipt" busy={busy} contextKey={item.fingerprint} fields={[quantityField, evidenceField]} action={(values, key) => perform(() => tool.receiveStock(item.id, { quantity: values.quantity!, evidenceReference: values.reference! }, key, item.fingerprint), 'Stock receipt recorded once with its delivery reference.')} /></details>
      <details><summary>Reserve {item.name} for a job</summary>{jobs.length ? <ActionForm label="Reserve stock" busy={busy} contextKey={item.fingerprint} fields={[{ key: 'project', label: 'Job', options: jobs }, quantityField, evidenceField]} action={(values, key) => perform(() => tool.reserveStock(item.id, { projectId: values.project!, quantity: values.quantity!, evidenceReference: values.reference! }, key, item.fingerprint), 'Stock reserved for the identified job.')} /> : <p>Record the job first, then reserve its stock.</p>}</details></> : null}
    <details><summary>Recount {item.name}</summary><p>Record the physical total on hand. Earlier movements remain in history. Resolve reservations before lowering stock below their balance.</p><ActionForm label="Record physical count" busy={busy} contextKey={item.fingerprint} fields={[{ key: 'quantity', label: 'Physical quantity' }, evidenceField]} action={(values, key) => perform(() => tool.countStock(item.id, { quantity: values.quantity!, evidenceReference: values.reference! }, key, item.fingerprint), 'Physical count recorded as a new correction. Earlier history preserved.')} /></details>
  </div>;
}

function ActionForm({ label, fields, busy, contextKey, action }: { label: string; fields: Field[]; busy: boolean; contextKey?: string; action: (values: Record<string, string>, requestKey: string) => Promise<boolean> }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((field) => [field.key, field.initial ?? ''])));
  const request = useRef<{ signature: string; key: string } | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault(); const signature = JSON.stringify([values, contextKey]);
    if (request.current?.signature !== signature) request.current = { signature, key: crypto.randomUUID() };
    void action(values, request.current.key).then((success) => { if (success) { request.current = null; setValues(Object.fromEntries(fields.map((field) => [field.key, field.initial ?? '']))); } });
  };
  return <form className="inventory__form" aria-label={label} onSubmit={submit}>{fields.map((field) => <label key={field.key}>{field.label}{field.optional ? ' (optional)' : ''}{field.options ? <select aria-label={field.label} value={values[field.key]} required={!field.optional} disabled={busy} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}><option value="">Choose a job</option>{field.options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select> : <input aria-label={field.label} value={values[field.key]} maxLength={field.key === 'reference' ? 500 : 200} required={!field.optional} disabled={busy} inputMode={/quantity|cost/.test(field.key) ? 'decimal' : undefined} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} />}</label>)}<button type="submit" className="morf__btn" disabled={busy}>{label}</button></form>;
}
