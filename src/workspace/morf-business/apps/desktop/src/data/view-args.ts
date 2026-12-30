/**
 * Map a widget's resolved ViewRequest params to the positional arguments the
 * emitted `view_<id>(p_tenant_id, ...)` Postgres function takes. The rule mirrors
 * the runtime binding (see @wholestack/runtime views/params): tenant id first,
 * then each manifest param in declared order, with a `DateRange` split into
 * `[from, to)` and an absent optional param passed as NULL. A named range
 * ('today', 'month') resolves with the runtime's own calendar rules.
 *
 * Pure so it is unit-testable without a store; the local ViewFetcher (next) uses
 * it to build the call.
 */
import { resolveDateRange, type DateRangePreset } from '../../../../packages/runtime/src/views/date-range';


export class ViewFetchError extends Error {
  readonly viewId?: string;
  constructor(message: string, viewId?: string) {
    super(message);
    this.name = 'ViewFetchError';
    this.viewId = viewId;
  }
}

export interface ViewParamSpec {
  name: string;
  /** Manifest param type, e.g. 'DateRange' | 'Status' | 'Int' | 'ProjectId'. */
  type: string;
  required: boolean;
}

export interface ManifestViewLike {
  id: string;
  params: ViewParamSpec[];
}

interface DateRangeValue {
  from?: unknown;
  to?: unknown;
}

export interface ViewClock {
  now: Date;
  timeZone: string;
}

/** "Today" on this Mac, not in UTC. */
const macClock = (): ViewClock => ({ now: new Date(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });

function namedRange(view: ManifestViewLike, name: string, clock: ViewClock): DateRangeValue {
  try {
    const range = resolveDateRange(name as DateRangePreset, clock);
    return { from: range.from, to: range.toExclusive };
  } catch (error) {
    throw new ViewFetchError(`view ${view.id}: ${(error as Error).message}`, view.id);
  }
}

/** Build `[tenantId, ...args]` for a view's function call. Throws ViewFetchError on a missing required param. */
export function viewArgs(view: ManifestViewLike, tenantId: string, params: Record<string, unknown>, clock: ViewClock = macClock()): unknown[] {
  const args: unknown[] = [tenantId];
  for (const p of view.params) {
    const value = params[p.name];
    if (p.type === 'DateRange') {
      const range = typeof value === 'string' ? namedRange(view, value, clock) : (value as DateRangeValue | undefined);
      if (!range || range.from == null || range.to == null) {
        if (p.required) {
          throw new ViewFetchError(`view ${view.id}: required DateRange param "${p.name}" is missing`, view.id);
        }
        args.push(null, null);
      } else {
        args.push(range.from, range.to);
      }
      continue;
    }
    if (value == null) {
      if (p.required) {
        throw new ViewFetchError(`view ${view.id}: required param "${p.name}" is missing`, view.id);
      }
      args.push(null);
    } else {
      args.push(value);
    }
  }
  return args;
}
