import { cx } from '@/cx';

/** Stands in for a line of text while it loads: put it where the text goes and it takes that line's exact height. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cx('block animate-breathe', className)}>
      <span className="skeleton">&nbsp;</span>
    </span>
  );
}
