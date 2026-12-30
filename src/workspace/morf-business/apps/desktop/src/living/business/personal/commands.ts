/**
 * A command on the week, applied: what it changes in the owner's list and what Morf says about it. Words and clicks go
 * through the same changes (model.ts), so there is one way to edit the week.
 */
import { addDays, addItem, changeItem, clearDone, dayName, dayShort, findItem, isoDay, merged, timeWords, type WeekData, type WeekItem } from './model';
import type { WeekCommand } from './words';

export interface Applied {
  readonly data: WeekData;
  /** What Morf says under the week. */
  readonly say: string;
  /** False when nothing changed (the words named nothing on the list). */
  readonly changed: boolean;
}

const when = (day: string | null, time: string | null, today: string) => [day ? (day === today || day === addDays(today, 1) ? dayName(day, today).toLowerCase() : `${dayName(day, today)} ${dayShort(day)}`) : null, time ? `at ${timeWords(time)}` : null].filter(Boolean).join(' ');
const q = (t: string) => `“${t}”`;
/** Calendar events and Apple Reminders are read, not written: a move or a tick is remembered here only. */
const outside = (i: WeekItem) => /^(?:cal|mac|rem|ext):/.test(i.id);

export function applyCommand(data: WeekData, external: readonly WeekItem[], cmd: Exclude<WeekCommand, { kind: 'show' }>, now: Date): Applied {
  const today = isoDay(now);
  const all = merged(data, external);
  const miss = (what: string): Applied => ({ data, changed: false, say: `I don’t see ${q(what)} on your week. Say it the way it’s written, or add it.` });
  const find = (what: string): WeekItem | Applied => {
    const hit = findItem(all, what);
    if (hit === 'many') return { data, changed: false, say: `More than one thing fits ${q(what)}. Say a bit more of its name.` };
    return hit ?? miss(what);
  };

  switch (cmd.kind) {
    case 'add': {
      const kind = cmd.item;
      const next = addItem(data, { kind, title: cmd.title, day: cmd.day, time: cmd.time, priority: cmd.priority });
      const w = when(cmd.day, cmd.time, today);
      const noun = kind === 'event' ? 'on your week' : kind === 'reminder' ? 'as a reminder' : 'on your list';
      return { data: next, changed: true, say: `Added ${q(cmd.title)} ${noun}${w ? ` for ${w}` : ', with no day yet'}. It’s kept on this Mac.` };
    }
    case 'move': {
      const it = find(cmd.what);
      if (!('title' in it)) return it;
      const next = changeItem(data, it.id, { day: cmd.day, ...(cmd.time ? { time: cmd.time } : {}) });
      const w = when(cmd.day, cmd.time ?? it.time, today);
      return { data: next, changed: true, say: `Moved ${q(it.title)} to ${w}.${outside(it) ? ' It moved on your week here; your calendar itself isn’t changed.' : ''}` };
    }
    case 'done': {
      const it = find(cmd.what);
      if (!('title' in it)) return it;
      return { data: changeItem(data, it.id, { done: !cmd.undo }), changed: true, say: cmd.undo ? `${q(it.title)} is back on your list.` : `Ticked off ${q(it.title)}.${outside(it) ? ' Ticked here only; Reminders and your calendar aren’t changed.' : ''}` };
    }
    case 'priority': {
      const it = find(cmd.what);
      if (!('title' in it)) return it;
      return { data: changeItem(data, it.id, { priority: cmd.on }), changed: true, say: cmd.on ? `${q(it.title)} is a priority now.` : `${q(it.title)} is no longer a priority.` };
    }
    case 'remove': {
      const it = find(cmd.what);
      if (!('title' in it)) return it;
      return { data: changeItem(data, it.id, { hidden: true }), changed: true, say: `Took ${q(it.title)} off your week.${outside(it) ? ' It’s hidden here only; your calendar still has it.' : ''}` };
    }
    case 'clear': {
      const n = data.items.filter((i) => i.done).length;
      return n ? { data: clearDone(data), changed: true, say: `Cleared ${n} finished ${n === 1 ? 'item' : 'items'}.` } : { data, changed: false, say: 'Nothing is ticked off yet.' };
    }
  }
}
