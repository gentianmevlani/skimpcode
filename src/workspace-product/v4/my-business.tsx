/**
 * My Business: everything for running the business, one rail and one page at a time (Morf's business features, moved
 * into SkimpCode). Until there are records it is one page that brings them in: not everyone runs a business.
 * Records stay in a database on this Mac. Each change is shown and confirmed before it is saved.
 */
import { Component, lazy, Suspense, useCallback, useState, type ReactNode } from 'react';
import type { FeedId } from '../../../shared/feeds/integration-feeds';
import type { SuiteItem } from '@skimpcode/my-business';
import { KeyForm, useFeedCatalog } from './home/service-widgets';
import { PageHead } from './ui';
import './my-business.css';

const MyBusinessSuite = lazy(() => import('@skimpcode/my-business').then((m) => ({ default: m.MyBusinessSuite })));

export const BUSINESS_RAIL: readonly (readonly [group: string | null, items: readonly (readonly [SuiteItem, string])[]])[] = [
  [null, [['dashboard', 'Dashboard']]],
  ['Get paid', [['text', 'Text to Paid'], ['invoices', 'Invoices'], ['estimates', 'Estimates'], ['customers', 'Customers']]],
  ['Work', [['jobs', 'Jobs'], ['schedule', 'Job schedule'], ['shifts', 'Staff shifts'], ['extras', 'Extras'], ['inventory', 'Inventory']]],
  ['Money', [['money', 'Money'], ['payroll', 'Payroll'], ['os', 'Money leak'], ['timewarp', 'Time Warp'], ['closing', 'Closing time']]],
  ['Grow', [['autopilot', 'Autopilot'], ['campaign', 'Campaigns'], ['newsletter', 'Newsletter'], ['announcement', 'Announcements'], ['routines', 'Routines']]],
  ['Records', [['connect', 'Connect'], ['data', 'Your data']]],
];
/** Pages reached from another page: the rail keeps the one they belong to lit. */
const PARENT: Partial<Record<SuiteItem, SuiteItem>> = { import: 'connect', bill: 'invoices' };
const KEY = 'islx.v4.business.item';
const STARTED = 'islx.v4.business.started';
const known = (id: string | null): SuiteItem => BUSINESS_RAIL.flatMap(([, items]) => items).find(([i]) => i === id)?.[0] ?? 'dashboard';

/** One page that breaks never takes the rail with it: another page still opens. */
class Guard extends Component<{ item: SuiteItem; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  override componentDidUpdate(before: { item: SuiteItem }) { if (this.state.failed && before.item !== this.props.item) this.setState({ failed: false }); }
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    return this.state.failed
      ? <p className="biz-quiet" role="alert">This page stopped. Your records are untouched. <button type="button" className="biz-btn" onClick={() => this.setState({ failed: false })}>Open it again</button></p>
      : this.props.children;
  }
}

export function MyBusinessPage({ inPanel = false }: { readonly inPanel?: boolean }) {
  const [started, setStarted] = useState(() => localStorage.getItem(STARTED) === '1');
  const [item, setItem] = useState<SuiteItem>(() => (started ? known(localStorage.getItem(KEY)) : 'dashboard'));
  const [service, setService] = useState<FeedId | null>(null);
  const [catalog, publish] = useFeedCatalog();
  const open = useCallback((next: SuiteItem) => { setItem(next); setService(null); localStorage.setItem(KEY, next); }, []);
  const connect = useCallback((id: string) => setService(id as FeedId), []);
  const begin = useCallback((any: boolean) => { setStarted(any); localStorage.setItem(STARTED, any ? '1' : '0'); }, []);
  const entry = service ? catalog?.find((c) => c.id === service) : undefined;
  const lit = PARENT[item] ?? item;
  return (
    <div className={`page my-business-page ${inPanel ? 'in-panel' : ''}`}>
      {inPanel ? null : <PageHead label="Run" title="My Business" desc="Customers, jobs and money in one place. Records stay on this Mac." />}
      <div className="biz" data-first={started ? undefined : ''}>
        {started ? <nav className="biz-rail" aria-label="My Business">
          {BUSINESS_RAIL.map(([group, items]) => (
            <div key={group ?? 'top'} role="group" aria-label={group ?? undefined}>
              {group ? <p aria-hidden="true">{group}</p> : null}
              {items.map(([id, label]) => <button key={id} type="button" aria-current={lit === id ? 'page' : undefined} data-testid={`business-item-${id}`} onClick={() => open(id)}>{label}</button>)}
            </div>
          ))}
        </nav> : null}
        <div className="biz-main" data-item={item}>
          {started || item === 'dashboard' ? null : <button type="button" className="biz-back" onClick={() => open('dashboard')}>Back</button>}
          {entry ? (
            <section className="biz-card biz-key" aria-label={`Connect ${entry.name}`}>
              <h2>Connect {entry.name}</h2>
              <KeyForm
                key={entry.id}
                entry={entry}
                note={null}
                onDone={(next) => {
                  publish(next);
                  setService(null);
                  window.dispatchEvent(new Event('my-business:keys-updated'));
                }}
                onCancel={() => setService(null)}
              />
            </section>
          ) : null}
          <Guard item={item}>
            <Suspense fallback={<p className="biz-quiet" role="status">Opening your business…</p>}>
              <MyBusinessSuite item={item} onItem={open} onConnect={connect} onStarted={begin} />
            </Suspense>
          </Guard>
        </div>
      </div>
    </div>
  );
}
