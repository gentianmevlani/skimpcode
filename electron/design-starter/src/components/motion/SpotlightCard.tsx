import { useRef, type PointerEvent, type ReactNode } from 'react';
import { cx } from '@/cx';

/** A card with a soft light that follows the mouse. The look decides how bright; in editorial there is none. */
export function SpotlightCard({ children, className }: { children: ReactNode; className?: string }) {
  const light = useRef<HTMLSpanElement>(null);

  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    light.current!.style.transform = `translate(${event.clientX - box.left}px, ${event.clientY - box.top}px)`;
  };

  return (
    <div onPointerMove={follow} className={cx('group card relative isolate overflow-hidden', className)}>
      <span ref={light} aria-hidden className="pointer-events-none absolute top-0 left-0 -z-1 opacity-0 transition-opacity duration-base group-hover:opacity-100">
        <span className="spotlight" />
      </span>
      {children}
    </div>
  );
}
