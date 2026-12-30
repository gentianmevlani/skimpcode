// @ts-nocheck
/**
 * FlipClock (owner, 2026-11-09: "for the main card, add these clocks in"): each digit is a dark tile whose number
 * slides out and the next slides in. Takes the time from its parent so it ticks with the rest of the card.
 */
import { AnimatePresence, MotionConfig, motion } from 'motion/react';

import './clock-faces.css';

function Digit({ value }: { value: number }) {
  return (
    <span className="flip-clock__digit" aria-hidden="true">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={value}
          className="flip-clock__num"
          initial={{ y: -40, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 40, opacity: 0 }}
          transition={{ duration: 0.3 }}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

const pair = (n: number) => String(n).padStart(2, '0').split('').map(Number) as [number, number];

/** Hours, minutes and (optionally) seconds as flipping tiles. `hour12` writes 1 to 12 in place of 0 to 23. */
export function FlipClock({ now, seconds = true, hour12 = false }: { now: Date; seconds?: boolean; hour12?: boolean }) {
  const groups: { id: string; digits: [number, number] }[] = [
    { id: 'h', digits: pair(hour12 ? ((now.getHours() + 11) % 12) + 1 : now.getHours()) },
    { id: 'm', digits: pair(now.getMinutes()) },
  ];
  if (seconds) groups.push({ id: 's', digits: pair(now.getSeconds()) });
  return (
    <span className="flip-clock" aria-hidden="true">
      <MotionConfig reducedMotion="user">{groups.map((g, i) => (
        <span key={g.id} className="flip-clock__group">
          {i > 0 ? <span className="flip-clock__colon">:</span> : null}
          <Digit value={g.digits[0]} />
          <Digit value={g.digits[1]} />
        </span>
      ))}</MotionConfig>
    </span>
  );
}

export default FlipClock;
