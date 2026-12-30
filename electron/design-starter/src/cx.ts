/** Joins class names and drops the empty ones: cx('card', open && 'shadow-pressed'). */
export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');
