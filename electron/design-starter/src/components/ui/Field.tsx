import { useId, type ComponentProps } from 'react';
import { Label } from 'radix-ui';
import { cx } from '@/cx';

interface FieldProps extends ComponentProps<'input'> {
  label: string;
  hint?: string;
  /** What is wrong and how to fix it. Takes the place of the hint. */
  error?: string;
}

/** A labelled input. The line below it is always there, so an error does not push the form down. */
export function Field({ label, hint, error, className, ...input }: FieldProps) {
  const id = useId();
  return (
    <div className={className}>
      <Label.Root htmlFor={id} className="text-small font-semibold">{label}</Label.Root>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-note`}
        className={cx('mt-1 block min-h-touch w-full min-w-0 rounded-control bg-field px-3 text-body shadow-field transition-shadow duration-fast placeholder:text-3', error && 'shadow-invalid')}
        {...input}
      />
      <p id={`${id}-note`} className={cx('mt-1 min-h-5 text-small', error ? 'text-danger' : 'text-3')}>{error ?? hint}</p>
    </div>
  );
}
