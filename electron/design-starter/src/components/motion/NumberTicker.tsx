import { useEffect, useRef } from 'react';
import { animate, useReducedMotion } from 'motion/react';

/** Counts from the old number to the new one when it changes. The first number is simply there. */
export function NumberTicker({ value, format = String }: { value: number; format?: (value: number) => string }) {
  const shown = useRef(value);
  const text = useRef<HTMLSpanElement>(null);
  const write = useRef(format);
  const still = useReducedMotion();
  write.current = format;

  useEffect(() => {
    const put = (now: number) => {
      shown.current = now;
      if (text.current) text.current.textContent = write.current(now);
    };
    if (still || shown.current === value) return put(value);
    const run = animate(shown.current, value, { duration: 0.6, ease: [0.16, 1, 0.3, 1], onUpdate: put });
    return () => run.stop();
  }, [value, still]);

  return (
    <span className="tabular-nums">
      <span ref={text} aria-hidden>{format(shown.current)}</span>
      <span className="sr-only">{format(value)}</span>
    </span>
  );
}
