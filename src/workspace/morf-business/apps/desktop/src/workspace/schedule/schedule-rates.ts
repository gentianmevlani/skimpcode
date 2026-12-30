/**
 * Pay rates for the Schedule maker's labor cost line, read (never written) from the Payroll & money maker's book for the
 * same business. Only hourly people have a rate here; a salaried person's or one with no rate yet reads null, and the
 * cost line says their hours aren't priced. The overtime multiple follows Payroll's rule (1 when the owner turned it off).
 */
import { bookOf, subscribeBooks } from '../payroll/payroll-book';
import { sameName, type RateOf } from './shifts';

export const subscribeRates = subscribeBooks;

export function payrollRates(scope: string): { readonly rateOf: RateOf; readonly overtimeTimes: number; readonly any: boolean } {
  let people: ReturnType<typeof bookOf>['people'] = [];
  let times = 1.5;
  try {
    const book = bookOf(scope);
    people = book.people;
    times = book.overtime.on ? book.overtime.times : 1;
  } catch { /* no payroll book on this Mac: no rates */ }
  const rateOf: RateOf = (person) => {
    const p = people.find((x) => sameName(x.name, person));
    return p && p.pay.kind === 'hourly' && typeof p.pay.cents === 'number' ? p.pay.cents : null;
  };
  return { rateOf, overtimeTimes: times, any: people.some((p) => p.pay.kind === 'hourly' && typeof p.pay.cents === 'number') };
}
