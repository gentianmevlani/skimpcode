import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cx } from '@/cx';

/** Rises into place when you scroll to it. Visible from the start, so nothing is lost if the script never runs. */
export function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [arriving, setArriving] = useState(false);

  useEffect(() => {
    let first = true;
    const watcher = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        if (!first) setArriving(true); // on screen from the start: leave it alone, a late fade would blink
        watcher.disconnect();
      }
      first = false;
    });
    watcher.observe(ref.current!);
    return () => watcher.disconnect();
  }, []);

  return <div ref={ref} className={cx(arriving && 'animate-rise', className)}>{children}</div>;
}
