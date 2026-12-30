import { useState, type ReactNode } from 'react';
import { NumberTicker } from '@/components/motion/NumberTicker';
import { Skeleton } from '@/components/motion/Skeleton';
import { StateView } from '@/components/motion/StateView';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/Tabs';
import type { Lift, Status } from '@/data/fixtures';
import { day, money, time } from '@/format';
import { ChevronLeft, ChevronRight } from '@/icons';
import { cx } from '@/cx';

const PAGE = 8;
const TABS = [
  { value: 'all', label: 'All' },
  { value: 'to confirm', label: 'To confirm' },
  { value: 'booked', label: 'Booked' },
  { value: 'ashore', label: 'Ashore' },
] as const;

interface LiftTableProps {
  status: Status;
  rows: readonly Lift[];
  onRetry: () => void;
  /** What to offer when the week is empty. */
  action: ReactNode;
}

export function LiftTable({ status, rows, onRetry, action }: LiftTableProps) {
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('all');
  const [page, setPage] = useState(0);
  const loaded = status === 'filled' || status === 'pending';
  const chosen = tab === 'all' ? rows : rows.filter((row) => row.status === tab);
  const last = Math.max(0, Math.ceil(chosen.length / PAGE) - 1);
  const at = Math.min(page, last);
  const shown = chosen.slice(at * PAGE, (at + 1) * PAGE);
  const noneHere = loaded && chosen.length === 0;

  return (
    <Tabs
      label="Which lifts"
      value={tab}
      onChange={(next) => { setTab(next); setPage(0); }}
      tabs={TABS.map((entry) => ({ ...entry, count: loaded ? rows.filter((row) => entry.value === 'all' || row.status === entry.value).length : undefined }))}
      // Above the rows, so the buttons stay under the pointer when the last page is short.
      aside={
        <div className="flex items-center gap-2">
          <p aria-live="polite" className="mr-2 text-small text-2">
            {shown.length ? `${at * PAGE + 1} to ${at * PAGE + shown.length} of ${chosen.length.toLocaleString('en-US')}` : status === 'loading' ? 'Loading' : status === 'error' ? 'Not loaded' : 'No lifts'}
          </p>
          <Button tone="quiet" aria-label="Earlier lifts" className="px-3" disabled={at === 0} onClick={() => setPage(at - 1)}><ChevronLeft aria-hidden className="size-4" /></Button>
          <Button tone="quiet" aria-label="Later lifts" className="px-3" disabled={at >= last} onClick={() => setPage(at + 1)}><ChevronRight aria-hidden className="size-4" /></Button>
        </div>
      }
    >
      <div className="card">
        <StateView
          status={noneHere ? 'empty' : status}
          onRetry={onRetry}
          loading={<Rows />}
          empty={noneHere
            ? { title: `Nothing ${tab} right now`, hint: 'The other tabs may have what you are looking for.', action: <Button tone="quiet" onClick={() => setTab('all')}>Show all lifts</Button> }
            : { title: 'No lifts this week', hint: 'The hoist is free on every tide. The first booking gets the pick of them.', action }}
          error={{ title: 'The list did not load', hint: 'The yard server did not answer. Bookings are safe, this page just cannot show them yet.' }}
        >
          <Rows rows={shown} />
          <p className="flex justify-between gap-4 pt-4 text-small text-2">
            Total for these {chosen.length.toLocaleString('en-US')} lifts
            <span className="font-semibold text-1"><NumberTicker value={chosen.reduce((sum, row) => sum + row.fee, 0)} format={money} /></span>
          </p>
        </StateView>
      </div>
    </Tabs>
  );
}

const CELL = 'py-3 pr-4 align-top wrap-anywhere last:pr-0';

/** The table, or the same table in grey bars when there are no rows yet: same cells, same heights. */
function Rows({ rows }: { rows?: readonly Lift[] }) {
  return (
    <table className="w-full table-fixed text-left">
      <caption className="sr-only">Lifts this week</caption>
      <thead className="text-small text-3">
        <tr className="border-b border-subtle *:pr-4 *:pb-2 *:font-normal *:last:pr-0">
          <th scope="col" className="w-2/7 md:w-1/6 lg:w-1/8">When</th>
          <th scope="col" className="md:w-1/4">Boat</th>
          <th scope="col" className="hidden md:table-cell">Job</th>
          <th scope="col" className="hidden w-1/8 text-right lg:table-cell lg:pr-10">Draught</th>
          <th scope="col" className="hidden w-1/8 lg:table-cell">Status</th>
          <th scope="col" className="w-1/3 text-right sm:w-1/4 md:w-1/6">Price</th>
        </tr>
      </thead>
      <tbody>
        {rows ? rows.map((row) => (
          <tr key={row.id} className="border-b border-subtle transition-colors hover:bg-hover">
            <td className={CELL}><span className="block">{time(row.startsAt)}</span><span className="block text-small text-3">{day(row.startsAt)}</span></td>
            <th scope="row" className={cx(CELL, 'font-normal')}><span className="block font-semibold">{row.boat}</span><span className="block text-small text-3">{row.model}</span></th>
            <td className={cx(CELL, 'hidden md:table-cell')}><span className="block">{row.job}</span><span className="block text-small text-3">{row.owner}</span></td>
            <td className={cx(CELL, 'hidden text-right lg:table-cell lg:pr-10')}>{row.draughtM.toFixed(2)} m</td>
            <td className={cx(CELL, 'hidden lg:table-cell')}><StatusWord status={row.status} /></td>
            <td className={cx(CELL, 'text-right')}><span className="block">{money(row.fee)}</span><span className="block text-small lg:hidden"><StatusWord status={row.status} /></span></td>
          </tr>
        )) : Array.from({ length: PAGE }, (_, i) => (
          <tr key={i} className="border-b border-subtle">
            <td className={CELL}><Skeleton className="w-1/2" /><Skeleton className="w-2/3 text-small" /></td>
            <td className={CELL}><Skeleton className={i % 3 ? 'w-1/2' : 'w-3/4'} /><Skeleton className="w-2/3 text-small" /></td>
            <td className={cx(CELL, 'hidden md:table-cell')}><Skeleton className="w-2/3" /><Skeleton className="w-1/2 text-small" /></td>
            <td className={cx(CELL, 'hidden lg:table-cell lg:pr-10')}><Skeleton className="ml-auto w-1/2" /></td>
            <td className={cx(CELL, 'hidden lg:table-cell')}><Skeleton className="w-2/3" /></td>
            <td className={CELL}><Skeleton className="ml-auto w-1/2" /><Skeleton className="ml-auto w-1/3 text-small lg:hidden" /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const STATUS = { 'to confirm': ['To confirm', 'font-semibold'], booked: ['Booked', 'text-2'], ashore: ['Ashore', 'text-success'] } as const;

function StatusWord({ status }: { status: Lift['status'] }) {
  const [word, colour] = STATUS[status];
  return <span className={colour}>{word}</span>;
}
