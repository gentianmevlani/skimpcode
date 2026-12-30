/**
 * What SkimpCode sees of My Business. The code under this folder is Morf's business workspace copied as Morf ships and
 * tests it (its own type graph reaches Morf's compiler packages, which SkimpCode does not carry), so SkimpCode's
 * typecheck stops here. The build aliases `@skimpcode/my-business` to mount.tsx; keep the two in step.
 */
import type { JSX } from 'react';

export type SuiteItem = 'dashboard' | 'customers' | 'estimates' | 'invoices' | 'bill' | 'text' | 'jobs' | 'extras' | 'schedule' | 'shifts' | 'inventory'
  | 'money' | 'payroll' | 'os' | 'timewarp' | 'autopilot' | 'newsletter' | 'campaign' | 'announcement' | 'routines' | 'closing' | 'connect' | 'import' | 'data';
export declare const LOCAL_ACCOUNT: string;
export declare function MyBusinessSuite(props: { item: SuiteItem; onItem(item: SuiteItem): void; onConnect(service: string): void; onStarted(started: boolean): void }): JSX.Element;
