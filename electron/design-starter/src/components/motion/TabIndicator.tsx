import { motion } from 'motion/react';

/** Marks the chosen tab and slides to the next one. Render it inside the active item only; `group` is one id per tab row. */
export function TabIndicator({ group }: { group: string }) {
  return (
    <motion.span
      aria-hidden
      layoutId={group}
      layoutDependency={group}
      transition={{ type: 'spring', stiffness: 480, damping: 40 }}
      className="marker absolute"
    />
  );
}
