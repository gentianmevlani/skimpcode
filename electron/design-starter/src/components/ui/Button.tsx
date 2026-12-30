import type { ComponentProps } from 'react';
import { Slot } from 'radix-ui';
import { cx } from '@/cx';

interface ButtonProps extends ComponentProps<'button'> {
  /** primary: the one main action. quiet: everything else. danger: deletes or cancels something. */
  tone?: 'primary' | 'quiet' | 'danger';
  /** Puts the button's look on its child, for a link: <Button asChild><a href="/tide">Tide</a></Button>. */
  asChild?: boolean;
}

const TONES = {
  primary: 'bg-accent text-accent-text shadow-raised hover:bg-accent-hover',
  quiet: 'bg-control text-1 shadow-control hover:bg-control-hover',
  danger: 'bg-danger text-accent-text shadow-raised hover:opacity-90',
};

export function Button({ tone = 'primary', asChild, className, type = 'button', ...rest }: ButtonProps) {
  const Tag = asChild ? Slot.Root : 'button';
  return (
    <Tag
      type={asChild ? undefined : type}
      className={cx(
        'inline-flex min-h-touch min-w-touch items-center justify-center gap-2 rounded-control px-5 py-2 text-small font-semibold whitespace-nowrap transition duration-fast active:translate-y-px active:shadow-pressed disabled:pointer-events-none disabled:opacity-50',
        TONES[tone],
        className,
      )}
      {...rest}
    />
  );
}
