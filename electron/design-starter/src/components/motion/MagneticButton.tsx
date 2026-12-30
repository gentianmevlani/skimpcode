import type { ComponentProps, PointerEvent } from 'react';
import { motion, useReducedMotion, useSpring } from 'motion/react';
import { Button } from '@/components/ui/Button';

const REACH = 6; // px, small enough that the button never leaves the pointer

/** A Button that leans towards the mouse. For the one main action of a page, never for a row of buttons. */
export function MagneticButton(props: ComponentProps<typeof Button>) {
  const still = useReducedMotion();
  const x = useSpring(0, { stiffness: 260, damping: 22 });
  const y = useSpring(0, { stiffness: 260, damping: 22 });

  const lean = (event: PointerEvent<HTMLSpanElement>) => {
    if (still || event.pointerType !== 'mouse') return;
    const box = event.currentTarget.getBoundingClientRect();
    x.set(((event.clientX - box.left) / box.width - 0.5) * 2 * REACH);
    y.set(((event.clientY - box.top) / box.height - 0.5) * 2 * REACH);
  };
  const rest = () => { x.set(0); y.set(0); };

  return (
    <span className="inline-flex" onPointerMove={lean} onPointerLeave={rest}>
      <motion.span className="inline-flex" style={{ x, y }}>
        <Button {...props} />
      </motion.span>
    </span>
  );
}
