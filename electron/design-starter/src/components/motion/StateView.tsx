import type { ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import type { Status } from '@/data/fixtures';
import { cx } from '@/cx';

interface StateViewProps {
  status: Status;
  /** Same size and shape as the filled view, so nothing jumps. */
  loading: ReactNode;
  empty: { title: string; hint: string; action?: ReactNode };
  error: { title: string; hint: string };
  onRetry: () => void;
  /** The filled view. It stays, dimmed, while something is saved ('pending'). */
  children: ReactNode;
}

/** The five states of anything that loads: loading, empty, error with a retry, filled, pending. */
export function StateView({ status, loading, empty, error, onRetry, children }: StateViewProps) {
  const note = status === 'empty' ? empty : status === 'error' ? error : null;
  return (
    <div aria-busy={status === 'loading' || status === 'pending'}>
      <p role="status" className="sr-only">{status === 'loading' ? 'Loading' : status === 'pending' ? 'Saving' : ''}</p>
      {status === 'loading' && loading}
      {note && (
        <div role={status === 'error' ? 'alert' : undefined} className="flex animate-fade flex-col items-start gap-2 py-12">
          <p className={cx('text-lead font-semibold', status === 'error' && 'text-danger')}>{note.title}</p>
          <p className="max-w-lead text-2">{note.hint}</p>
          <div className="mt-4">{status === 'error' ? <Button onClick={onRetry}>Try again</Button> : empty.action}</div>
        </div>
      )}
      {(status === 'filled' || status === 'pending') && (
        <div className={cx('animate-fade transition-opacity duration-base', status === 'pending' && 'opacity-60')}>{children}</div>
      )}
    </div>
  );
}
