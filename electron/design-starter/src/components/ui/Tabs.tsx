import { useId, type ReactNode } from 'react';
import { Tabs as Radix } from 'radix-ui';
import { TabIndicator } from '@/components/motion/TabIndicator';
import { cx } from '@/cx';

interface TabsProps<T extends string> {
  /** What the tabs choose between, for screen readers. */
  label: string;
  tabs: readonly { value: T; label: string; count?: number }[];
  value: T;
  onChange: (value: T) => void;
  /** Sits at the far end of the row, such as paging. */
  aside?: ReactNode;
  children: ReactNode;
}

export function Tabs<T extends string>({ label, tabs, value, onChange, aside, children }: TabsProps<T>) {
  const group = useId();
  return (
    <Radix.Root value={value} onValueChange={(next) => onChange(next as T)}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <Radix.List aria-label={label} className="tab-row flex max-w-full">
          {tabs.map((tab) => (
            <Radix.Trigger
              key={tab.value}
              value={tab.value}
              className={cx('relative isolate inline-flex min-h-touch min-w-touch items-center justify-center gap-2 rounded-inner px-3 text-small font-semibold whitespace-nowrap transition-colors sm:px-4', tab.value === value ? 'text-marker-text' : 'text-2 hover:text-1')}
            >
              {tab.value === value && <TabIndicator group={group} />}
              {tab.label}
              {tab.count !== undefined && <span className="hidden font-normal text-3 sm:inline">{tab.count.toLocaleString('en-US')}</span>}
            </Radix.Trigger>
          ))}
        </Radix.List>
        {aside}
      </div>
      <Radix.Content value={value} className="mt-4">{children}</Radix.Content>
    </Radix.Root>
  );
}
