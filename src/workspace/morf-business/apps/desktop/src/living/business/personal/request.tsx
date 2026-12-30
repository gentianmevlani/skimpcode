/**
 * "Help me organize my week": the owner's week opens as a surface, and while it is up the owner edits it in words
 * ("move the dentist to Thursday", "add call the bank tomorrow", "done with the invoices"). The same words work when the
 * week is not on screen as long as they are plainly about the owner's own list.
 */
import { sampleOf } from '../../../answers/sample/mode';
import type { LivingContext, LivingRequest, LivingShow } from '../../requests/types';
import { boardWeekItems, wallScope } from '../../../wall/saved';
import { applyCommand } from './commands';
import { addDays, addItem, dayDate, defaultStorage, isoDay, layoutWeek, loadWeek, merged, saveWeek, type WeekItem } from './model';
import { PersonalWeek } from './PersonalWeek';
import { readOutside } from './source';
import { readWeekWords } from './words';

export const WEEK_KEY = 'personal:week';

/** The first day the week on screen shows, kept so a change of words reshapes the same week. */
let shownFrom: string | null = null;

const mondayAfter = (day: string) => addDays(day, ((8 - dayDate(day).getDay()) % 7) || 7);
/** The week that shows `day`: this one from today, or the Monday-first week it falls in. */
function fromFor(day: string | null, today: string, current: string): string {
  if (!day) return current;
  if (day >= current && day <= addDays(current, 6)) return current;
  if (day < today) return today;
  const monday = dayDate(day).getDay() === 1 ? day : addDays(day, -((dayDate(day).getDay() + 6) % 7));
  return monday > today ? monday : today;
}

/** One list per business; a sample business (the demo) never shares the owner's. */
export const personalScope = (store: LivingContext['store']): string => { const demo = sampleOf(store); return `${demo ? `demo:${demo}:` : ''}${store.tenantId ?? ''}`; };

export function weekSurface(scope: string, from: string, line: string, board: string | null = null): LivingShow {
  shownFrom = from;
  return { key: WEEK_KEY, line, node: <PersonalWeek scope={scope} from={from} board={board} /> };
}

/** Verbs that are plainly an edit of the week: with no match they are told so; anything else goes on to Morf. */
const EXPLICIT = /^(?:please |can you |could you )?(?:move|push|reschedule|shift|bump|postpone|put off|delay|mark|cross|tick|delete|remove|cancel)\b/i;

/**
 * A thing to add that names someone or something by what the records say ("call whoever owes me the most"): Morf
 * works out who first (answers/work-it-out.ts) and adds it to this same week, rather than writing the words down.
 */
const LOOK_UP = /\b(?:whoever|whichever|whomever|who owes|who hasn'?t|that owes|biggest|largest|smallest|most|least|highest|lowest|top|worst|best)\b/i;

/** Adds a reminder or task to the owner's week, the same list the words above edit. False when it cannot be saved. */
export function addToWeek(store: LivingContext['store'], item: { readonly title: string; readonly day: string | null; readonly kind: 'reminder' | 'task' }): boolean {
  const scope = personalScope(store);
  const storage = defaultStorage();
  return saveWeek(storage, addItem(loadWeek(storage, scope), { kind: item.kind, title: item.title, day: item.day, time: null, priority: false }), scope);
}

const countWords = (open: number, carried: number) => `${open} ${open === 1 ? 'thing' : 'things'} to do this week${carried ? `, and ${carried} carried over` : ''}.`;

export const personalWeekRequest: LivingRequest = async (said, ctx: Pick<LivingContext, 'store' | 'now' | 'openKey' | 'show'>) => {
  const open = ctx.openKey === WEEK_KEY;
  const cmd = readWeekWords(said, ctx.now, open);
  if (!cmd) return false;
  if (cmd.kind === 'add' && LOOK_UP.test(cmd.title)) return false;
  const scope = personalScope(ctx.store);
  // The board kept from a photo (wall/saved.ts) is part of the week, read only, like the calendar.
  const board = wallScope(ctx.store);
  const today = isoDay(ctx.now);
  const current = open && shownFrom ? shownFrom : today;
  const storage = defaultStorage();
  const data = loadWeek(storage, scope);

  if (cmd.kind === 'show') {
    const from = cmd.next ? mondayAfter(today) : today;
    const outside = await readOutside(from, 7);
    const view = layoutWeek(merged(data, [...outside.items, ...boardWeekItems(board, from, 7)]), from);
    const line = view.open || view.carried.length || view.someday.length ? `${cmd.next ? 'Next week' : 'Your week'}: ${countWords(view.open, view.carried.length)}` : `${cmd.next ? 'Next week is' : 'Your week is'} clear. Tell me what's on it.`;
    ctx.show(weekSurface(scope, from, outside.note && !outside.items.length ? `${line} ${outside.note}` : line, board), !open);
    return true;
  }

  const outside = await readOutside(today, 21);
  const applied = applyCommand(data, [...outside.items, ...boardWeekItems(board, today, 21)] as readonly WeekItem[], cmd, ctx.now);
  // Words that only look like they are about the week (nothing on it matches) go on to the rest of Morf.
  if (!applied.changed && !(open && EXPLICIT.test(said.trim()))) return false;
  let from = current;
  if (applied.changed) {
    if (!saveWeek(storage, applied.data, scope)) {
      ctx.show(weekSurface(scope, current, 'That change could not be saved on this Mac, so nothing changed.', board), !open);
      return true;
    }
    const day = cmd.kind === 'add' || cmd.kind === 'move' ? cmd.day : null;
    from = fromFor(day, today, current);
  }
  ctx.show(weekSurface(scope, from, applied.say, board), !open);
  return true;
};
