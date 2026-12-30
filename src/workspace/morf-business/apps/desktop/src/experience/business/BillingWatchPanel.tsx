import { useEffect, useRef, useState } from 'react';
import { bridgeAuthorizer } from '../../data/bridge-authorizer';
import {
  BILLING_WATCH_KINDS, BILLING_WATCH_LABEL, readBillingWatchAlerts, readBillingWatchRules, saveBillingWatchRule, validBillingDays,
  type BillingWatchAlert, type BillingWatchInput, type BillingWatchKind, type BillingWatchRule,
} from '../../data/billing-watch';
import { useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import type { InvoiceSettlements } from '../../data/invoice-settlements';
import type { WriteAuthorizer } from '../../data/local-writer';
import { formatUsdCents as usd } from '../../data/money-format';
import { financeScopeAuthorizer } from '../../data/native-finance-scope';
import type { LocalStore } from '../../data/store-plan';

type WatchRead = { store: LocalStore; rules: BillingWatchRule[]; alerts: BillingWatchAlert[] };
export function useBillingWatch(store: LocalStore | null, settlements: InvoiceSettlements | null) {
  const revision = useStoreRevision();
  const [read, setRead] = useState<WatchRead | null>(null);
  const [error, setError] = useState<LocalStore | null>(null);
  useEffect(() => {
    if (!store || !settlements) return;
    let live = true, running = false;
    async function check() {
      if (running || !store || !settlements) return;
      running = true;
      try {
        const rules = await readBillingWatchRules(store);
        const alerts = await readBillingWatchAlerts(store, settlements, rules);
        if (live) { setRead({ store, rules, alerts }); setError(null); }
      } catch {
        if (live) { setRead(null); setError(store); }
      } finally { running = false; }
    }
    void check();
    const timer = setInterval(() => void check(), 60_000);
    window.addEventListener('focus', check);
    return () => { live = false; clearInterval(timer); window.removeEventListener('focus', check); };
  }, [store, settlements, revision]);
  return { read: read?.store === store ? read : null, failed: !!store && error === store };
}

export function BillingWatchPanel({ store, settlements, proposal, expanded, authorize }: { store: LocalStore; settlements: InvoiceSettlements; proposal?: BillingWatchInput; expanded?: boolean; authorize?: WriteAuthorizer }) {
  const refresh = useRefreshStore();
  const { read, failed } = useBillingWatch(store, settlements);
  const [kind, setKind] = useState<BillingWatchKind>(proposal?.kind ?? 'completed_uninvoiced');
  const [days, setDays] = useState(String(proposal?.days ?? 2));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const details = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (proposal) { setKind(proposal.kind); setDays(String(proposal.days)); }
    if ((proposal || expanded) && details.current) {
      details.current.open = true;
      details.current.scrollIntoView?.({ block: 'nearest' });
    }
  }, [proposal, expanded]);

  async function save(rule: BillingWatchRule) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await saveBillingWatchRule(store, authorize ?? financeScopeAuthorizer(store, bridgeAuthorizer()), rule);
      refresh();
      setNotice(rule.enabled ? 'Billing rule enabled.' : 'Billing rule paused.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This billing rule could not be saved.');
    } finally { lock.current = false; setBusy(false); }
  }

  return <details className="extras__panel" ref={details} aria-label="Billing rules">
    <summary>Billing rules{read?.alerts.length ? ` · ${read.alerts.length} to review` : ''}</summary>
    <p>SkimpCode checks while your Mac and this business are open. Rules flag records for you to review.</p>
    {failed ? <p role="alert">Billing rules could not be checked. Open Money again to retry.</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    <form onSubmit={(event) => { event.preventDefault(); void save({ kind, days: Number(days), enabled: true }); }}>
      <label>Flag<select value={kind} disabled={busy} onChange={(event) => {
        const next = event.target.value as BillingWatchKind;
        setKind(next); setDays(String(read?.rules.find((rule) => rule.kind === next)?.days ?? (next === 'completed_uninvoiced' ? 2 : 7)));
      }}>
        {BILLING_WATCH_KINDS.map((value) => <option key={value} value={value}>{BILLING_WATCH_LABEL[value]}</option>)}
      </select></label>
      <label>{kind === 'completed_uninvoiced' ? 'Days after recorded completion' : 'Days past due'}<input type="number" min="1" max="365" step="1" required value={days} disabled={busy} onChange={(event) => setDays(event.target.value)} /></label>
      <button type="submit" className="morf__btn morf__btn--primary" disabled={busy || !validBillingDays(Number(days))}>Save and enable rule</button>
    </form>
    {read?.rules.length ? <ul>{read.rules.map((rule) => <li key={rule.kind}>
      {BILLING_WATCH_LABEL[rule.kind]} · {rule.days} {rule.days === 1 ? 'day' : 'days'} · {rule.enabled ? 'Enabled' : 'Paused'}{' '}
      <button type="button" className="morf__btn" disabled={busy} onClick={() => void save({ ...rule, enabled: !rule.enabled })}>{rule.enabled ? 'Pause' : 'Resume'}</button>
    </li>)}</ul> : null}
    {read?.rules.some((rule) => rule.enabled) ? <>
      <h3>Needs review</h3>
      {read.alerts.length ? <ul>{read.alerts.map((alert) => <li key={`${alert.kind}:${alert.id}`}>
        <strong>{alert.label}</strong> · {alert.kind === 'completed_uninvoiced' ? 'Completed' : 'Due'} {alert.date}
        {alert.amountCents !== undefined ? ` · ${usd(alert.amountCents)} outstanding` : null}
        <details><summary>Source</summary><p>{alert.evidence}</p></details>
      </li>)}</ul> : <p>No records match your enabled rules.</p>}
    </> : null}
  </details>;
}
