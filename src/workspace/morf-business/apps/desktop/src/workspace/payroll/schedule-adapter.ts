/**
 * Wires the Schedule maker's shifts into payroll when its module is in this build: Vite's glob is empty when
 * src/workspace/schedule/shifts.ts does not exist, so this file builds with or without the Schedule maker. Once it is
 * there and exports `shiftsFor`, payroll offers "From the Schedule" as the hours source.
 *
 * To wire it by hand instead, delete this file's import in payroll-maker.tsx and call
 * `setScheduleShifts(shiftsFor)` (hours-source.ts) where both makers are loaded.
 */
import { setScheduleShifts, type ShiftsFor } from './hours-source';

type ShiftsModule = { readonly shiftsFor?: unknown };

/** Wires the first module that exports a `shiftsFor` function; true when one did. */
export function wireScheduleFrom(modules: Readonly<Record<string, ShiftsModule>>): boolean {
  const fn = Object.values(modules).map((m) => m?.shiftsFor).find((f): f is ShiftsFor => typeof f === 'function');
  if (fn) setScheduleShifts(fn);
  return fn !== undefined;
}

/** Whether the Schedule maker's shifts were in the build. */
export const scheduleInBuild = wireScheduleFrom(import.meta.glob<ShiftsModule>('../schedule/shifts.ts', { eager: true }));
