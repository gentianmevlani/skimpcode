import type { ReactNode } from 'react';
import { Plus } from '@/icons';

interface DisclosureProps {
  title: string;
  children: ReactNode;
  /** Give several the same group and only one stays open. */
  group?: string;
  open?: boolean;
}

/** A row that opens. Built on <details>: the browser brings the keys, the screen reader words and find-in-page. */
export function Disclosure({ title, children, group, open }: DisclosureProps) {
  return (
    <details name={group} open={open} className="group border-b border-subtle">
      <summary className="flex min-h-touch list-none items-center justify-between gap-6 py-4 text-lead transition-colors hover:text-accent [&::-webkit-details-marker]:hidden">
        {title}
        <Plus aria-hidden className="size-5 shrink-0 transition-transform duration-base group-open:rotate-45" />
      </summary>
      <div className="max-w-prose pb-6 text-2 group-open:animate-fade">{children}</div>
    </details>
  );
}
