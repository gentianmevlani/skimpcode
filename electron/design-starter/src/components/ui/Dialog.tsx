import type { ReactNode } from 'react';
import { Dialog as Radix } from 'radix-ui';
import { X } from '@/icons';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button that opens it. Focus comes back to it when the dialog closes. */
  trigger: ReactNode;
  title: string;
  description: string;
  children: ReactNode;
}

/** For a task that needs the person's whole attention. Escape, a click outside and the cross all close it. */
export function Dialog({ open, onOpenChange, trigger, title, description, children }: DialogProps) {
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Overlay className="fixed inset-0 z-40 grid animate-fade place-items-center overflow-y-auto bg-scrim p-4 data-[state=closed]:animate-leave">
          <Radix.Content className="relative w-full max-w-dialog animate-rise rounded-card bg-surface-1 p-6 shadow-dialog focus:outline-none focus-visible:outline-2 data-[state=closed]:animate-leave sm:p-8">
            <Radix.Title className="pr-12 text-title">{title}</Radix.Title>
            <Radix.Description className="mt-3 text-2">{description}</Radix.Description>
            <div className="mt-6">{children}</div>
            <Radix.Close aria-label="Close" className="absolute top-4 right-4 inline-flex size-touch items-center justify-center rounded-control text-2 transition-colors hover:bg-control-hover hover:text-1">
              <X aria-hidden className="size-5" />
            </Radix.Close>
          </Radix.Content>
        </Radix.Overlay>
      </Radix.Portal>
    </Radix.Root>
  );
}
