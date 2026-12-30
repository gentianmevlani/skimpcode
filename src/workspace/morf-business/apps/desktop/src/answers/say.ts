/**
 * What Morf says on top of an answer: one plain sentence, written from the numbers the answer shows (never from a model,
 * so it can never disagree with the card under it).
 */
import type { AnswerData, AskPlan, CustomerPricesData, ItemCostsData, ItemPricesData } from './data';
import { daysFrom, overrun, significantOverrun } from './data';
import type { ReplayData } from '../replay/types';

/** "up 12% on the same days last week", "level with October", or nothing when there is nothing to compare with. */
export function against(now: number, before: number, label: string): string {
  if (!before) return '';
  const change = (now - before) / before;
  const pct = Math.round(Math.abs(change) * 100);
  return pct < 2 ? `level with ${label}` : `${change > 0 ? 'up' : 'down'} ${pct}% on ${label}`;
}

/** "this week so far", "October", "today": a period as a seller says it. */
function sellingWhen(label: string, running: boolean): string {
  if (label === 'today') return 'today';
  if (label.startsWith('this ')) return `${label}${running ? ' so far' : ''}`;
  return label.startsWith('the ') || label.startsWith('last ') ? label : `in ${label}`;
}

/** What a business that sells took in: the money, against the same days before, over how many sales. */
function shopLine(data: Extract<AnswerData, { kind: 'pulse' | 'sales' }>, today: string): string {
  const shop = data.shop!;
  const running = data.period.from <= today && today <= data.period.to;
  if (!data.billed) return `No sales ${sellingWhen(data.period.label, false)} yet.`;
  const vs = against(shop.compare.now, shop.compare.total, shop.compare.label);
  return `Sales records total ${money(data.billed)} ${sellingWhen(data.period.label, running)}${vs ? `, ${vs}` : ''}, across ${plural(shop.orders, 'sale')}.`;
}

function salesLine(data: Extract<AnswerData, { kind: 'sales' }>): string {
  const current = data.period.label === 'this month' || data.period.label === 'this year' || data.period.label === 'this quarter';
  const verb = current ? "You've billed" : 'You billed';
  const when = data.period.label === 'this month' ? 'this month so far' : `in ${data.period.label}`;
  let line = `${verb} ${money(data.billed)} ${when}`;
  if (data.compare?.billed) {
    const change = (data.billed - data.compare.billed) / data.compare.billed;
    const pct = Math.round(Math.abs(change) * 100);
    line += `, ${pct < 2 ? 'level with' : `${change > 0 ? 'up' : 'down'} ${pct}% on`} ${data.compare.label}`;
  }
  line += '.';
  if (data.draft && data.period.label !== 'this month') line += ` ${data.draft.label}'s pay apps hold ${money(data.draft.amount)} so far.`;
  return line;
}

export function money(v: number): string {
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2).replace(/\.?0+$/, '')}M`;
  if (abs >= 10_000) return `${sign}$${Math.round(abs / 1_000)}K`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
}

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** $79.99, $28, $1,480.50: money to the cent, as a price is said. */
export function moneyExact(v: number): string {
  const abs = Math.round(Math.abs(v) * 100) / 100;
  const whole = Number.isInteger(abs);
  return `${v < 0 ? '-' : ''}$${abs.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** "a, b and c", or the first three "and 2 more". */
export function listed(names: readonly string[]): string {
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : [...names];
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] ?? '';
}

export function weekdayName(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString('en-US', { weekday: 'long' });
}

const short = (name: string) => name.split(' ').slice(0, 2).join(' ');

/** Morf's line: what the answer means, in a sentence. */
export function headline(data: AnswerData, plan: AskPlan, today: string): string {
  const line = headlineFromRecords(data, plan, today);
  return ['sales', 'money_owed', 'jobs', 'customers', 'pulse', 'attention', 'replay'].includes(data.kind)
    ? `Legacy records: ${line} Native invoice balances and recorded funds are separate.` : line;
}

function headlineFromRecords(data: AnswerData, plan: AskPlan, today: string): string {
  switch (data.kind) {
    case 'week': {
      if (data.days.length === 1) {
        const items = data.days[0]!.items.filter((i) => i.state !== 'done');
        const first = items[0];
        return items.length ? `${data.period.label[0]!.toUpperCase()}${data.period.label.slice(1)}: ${plural(items.length, 'thing')} on the board${first ? `, starting with ${first.title.replace(/^\w+: /, '').toLowerCase()}` : ''}.` : `Nothing booked for ${data.period.label}.`;
      }
      if (!data.total) return `Nothing on the calendar for ${data.period.label}.`;
      const busiest = [...data.days].sort((a, b) => b.items.length - a.items.length)[0]!;
      const inspections = data.days.flatMap((d) => d.items).filter((i) => i.type === 'inspection' && i.state !== 'done').length;
      const tone = data.total >= 18 ? 'Busy week' : data.total >= 8 ? 'Steady week' : 'Light week';
      return `${tone}: ${plural(data.total, 'thing')} on the board${inspections ? `, ${plural(inspections, 'inspection')} still to come` : ''}. ${weekdayName(busiest.date)} is the heaviest.`;
    }
    case 'sales': {
      if (data.basis === 'sales') {
        const best = [...(data.shop?.days ?? [])].sort((a, b) => b.total - a.total)[0];
        return `${shopLine(data, today)}${best?.total && (data.shop?.days.length ?? 0) > 1 ? ` ${weekdayName(best.date)} was the best day at ${money(best.total)}.` : ''}`;
      }
      // Pay applications are monthly: asked for a day or a week, the answer is the month, and says so.
      const widened = plan.period && (plan.period.unit === 'day' || plan.period.unit === 'week') ? `Billing runs by the month, so here is ${data.period.label === 'this month' ? 'the month so far' : data.period.label}. ` : '';
      return widened + salesLine(data);
    }
    case 'money_owed': {
      if (!data.total) return 'No open amounts in these legacy records. Review current balances in Invoices.';
      const late = data.buckets.slice(2).reduce((s, b) => s + b.amount, 0);
      const who = plan.focus ? `${short(plan.focus.name)} has an open legacy amount of` : 'Legacy records show an open amount of';
      return `${who} ${money(data.total)}${late ? `. ${money(late)} of it is more than 60 days old` : ', all of it current'}.`;
    }
    case 'jobs': {
      if (data.detail) {
        const { job, figures } = data.detail;
        if (job.status === 'complete') return `${short(job.name)} is finished and ${Math.round(job.percent)}% billed, with ${money(figures.cost)} spent of its ${money(figures.budget)} budget.`;
        const gap = job.timePercent === null ? null : job.percent - job.timePercent;
        // No dates, no schedule to compare with: say what is billed and leave the pace out.
        const pace = gap === null ? '' : ` and ${gap < -5 ? 'running behind' : gap > 5 ? 'ahead of schedule' : 'on schedule'}`;
        return `${short(job.name)} is ${Math.round(job.percent)}% billed${pace}, with ${money(figures.cost)} spent of its ${money(figures.budget)} budget.`;
      }
      const active = data.jobs.filter((j) => j.status === 'active');
      if (!active.length) return data.jobs.length ? `${plural(data.jobs.length, 'job')} on the books, none running yet.` : 'No jobs on the books yet.';
      const behind = active.filter((j) => j.timePercent !== null && j.percent - j.timePercent < -5);
      const ahead = active.filter((j) => j.timePercent !== null && j.percent - j.timePercent > 5);
      if (!behind.length) return `${plural(active.length, 'active job')}, all on schedule${ahead.length ? ` and ${plural(ahead.length, 'job')} ahead` : ''}.`;
      return `${plural(active.length, 'active job')}. ${behind.map((j) => short(j.name)).join(' and ')} ${behind.length === 1 ? 'is' : 'are'} behind${ahead.length ? `; ${ahead.map((j) => short(j.name)).join(' and ')} ${ahead.length === 1 ? 'is' : 'are'} ahead` : ''}.`;
    }
    case 'job_costs': {
      if (!data.jobs.length) return 'No job costs recorded yet.';
      const over = data.jobs
        .map((j) => ({ j, over: j.lines.filter(significantOverrun).reduce((s, l) => s + overrun(l), 0) }))
        .filter((x) => x.over > 0)
        .sort((a, b) => b.over - a.over);
      if (!over.length) return `All ${plural(data.jobs.length, 'job')} are inside budget so far.`;
      const [worst, ...rest] = over;
      const others = rest.map((x) => short(x.j.name));
      return `${short(worst!.j.name)} is heading ${money(worst!.over)} over budget${others.length ? `, and ${others.slice(0, 2).join(' and ')}${others.length > 2 ? ` and ${others.length - 2} more` : ''} ${others.length === 1 ? 'has' : 'have'} lines running over` : ''}.`;
    }
    case 'bids': {
      const open = data.stages.filter((s) => s.stage === 'drafting' || s.stage === 'submitted');
      const value = open.reduce((s, x) => s + x.value, 0);
      const count = open.reduce((s, x) => s + x.count, 0);
      if (data.period) return count ? `${plural(count, 'open bid')} for ${data.period.label}, worth ${money(value)}.` : `No open bids for ${data.period.label}.`;
      const won = data.stages.find((s) => s.stage === 'won')!;
      const lost = data.stages.find((s) => s.stage === 'lost')!;
      const rate = data.winRate === null ? '' : ` You've won ${won.count} of ${won.count + lost.count} decided this year.`;
      return count ? `${money(value)} in the pipeline across ${plural(count, 'bid')}.${rate}` : `Nothing in the pipeline right now.${rate}`;
    }
    case 'attention': {
      if (!data.items.length) return 'Nothing needs you right now.';
      const top = data.items[0]!;
      const urgent = data.items.filter((i) => i.severity !== 'warning').length;
      const first = `${top.say.charAt(0).toUpperCase()}${top.say.slice(1)}`;
      return `${urgent ? `${plural(urgent, 'thing')} need${urgent === 1 ? 's' : ''} you now` : `${plural(data.items.length, 'thing')} to keep an eye on`}. ${first}.`;
    }
    case 'change_orders': {
      const pending = data.items.filter((c) => c.status === 'submitted');
      const approved = data.items.filter((c) => c.status === 'approved');
      if (!data.items.length) return 'No change orders yet.';
      return `${money(pending.reduce((s, c) => s + c.amount, 0))} in change orders waiting on approval${approved.length ? `, ${money(approved.reduce((s, c) => s + c.amount, 0))} approved so far` : ''}.`;
    }
    case 'crew': {
      const last = data.days[data.days.length - 1];
      if (data.period) {
        // The period that was asked for, whole.
        const gross = data.weeks.reduce((s, w) => s + w.gross, 0);
        const hours = Math.round(data.weeks.reduce((s, w) => s + w.hours, 0));
        if (data.weeks.length) return `Payroll for ${data.period.label} came to ${money(gross)} over ${hours} hours.`;
        return last ? `No payroll for ${data.period.label}; the last daily log in it had ${plural(last.total, 'person', 'people')} on site.` : `No payroll or daily logs for ${data.period.label}.`;
      }
      const week = data.weeks.filter((w) => w.end < today).slice(-1)[0];
      if (!last) return 'No daily logs yet.';
      const when = last.date === today ? 'today' : `on ${weekdayName(last.date)}`;
      return `${plural(last.total, 'person', 'people')} on site ${when} across ${plural(last.byProject.length, 'job')}${week ? `. Last week's payroll was ${money(week.gross)}` : ''}.`;
    }
    case 'paperwork': {
      const overdue = data.rfis.filter((r) => r.due && r.due < today).length;
      const resubmit = data.submittals.filter((s) => s.status === 'revise').length;
      return `${plural(data.rfis.length, 'open RFI')}${overdue ? ` (${overdue} overdue)` : ''} and ${plural(data.submittals.length, 'submittal')} in play${resubmit ? `, ${resubmit} to resubmit` : ''}.`;
    }
    case 'subs': {
      if (plan.focus?.type === 'sub' && data.subs[0]) {
        const s = data.subs[0];
        return s.days === null ? `${s.name}: no insurance certificate on file.` : s.days < 0 ? `${s.name}'s insurance expired ${plural(-s.days, 'day')} ago.` : `${s.name} is insured for ${plural(s.days, 'more day')}.`;
      }
      const expired = data.subs.filter((s) => s.days !== null && s.days < 0).length;
      const soon = data.subs.filter((s) => s.days !== null && s.days >= 0 && s.days <= 30).length;
      const missing = data.subs.filter((s) => s.days === null).length;
      const flags = [expired ? `${expired} with expired insurance` : '', missing ? `${missing} with no certificate on file` : '', soon ? `${soon} expiring within 30 days` : ''].filter(Boolean);
      const list = flags.length > 2 ? `${flags.slice(0, -1).join(', ')} and ${flags[flags.length - 1]}` : flags.join(' and ');
      return `${plural(data.subs.length, 'subcontractor')}${list ? `. ${list}` : ', all insured'}.`;
    }
    case 'customers': {
      if (data.basis === 'sales') {
        const best = data.clients[0];
        if (!best) return 'No sales to a named customer in the last year.';
        if (plan.focus) return `${best.name}: ${money(best.value)} over ${plural(best.jobs, 'order')} this past year${best.last ? `, the last on ${shortDay(best.last)}` : ''}${best.owed ? `; ${money(best.owed)} still owed` : ''}.`;
        const five = data.clients.slice(0, 5).reduce((s, c) => s + c.value, 0);
        const share = data.total ? Math.round((five / data.total) * 100) : 0;
        return `${best.name} is your best customer: ${money(best.value)} over ${plural(best.jobs, 'order')} this past year.${share ? ` Your top five bring in ${share}% of sales.` : ''}`;
      }
      const top = data.clients[0];
      if (!top) return 'No clients yet.';
      if (plan.focus) return `${top.name}: ${plural(top.jobs, 'job')}, ${money(top.value)} in contracts${top.owed ? `, ${money(top.owed)} owed` : ''}.`;
      return `${short(top.name)} is your biggest client at ${money(top.value)}, out of ${plural(data.clients.length, 'client')}.`;
    }
    case 'safety': {
      const open = data.incidents.filter((i) => i.status !== 'closed');
      const last = data.incidents[0];
      if (!last) return 'No safety incidents on record.';
      const since = daysFrom(last.date, today);
      return `${open.length ? `${plural(open.length, 'open incident')}: ${open[0]!.title.toLowerCase()}.` : 'No open incidents.'} ${plural(since, 'day')} since the last one.`;
    }
    case 'inspections': {
      const coming = data.items.filter((i) => i.status === 'scheduled');
      const failed = data.items.filter((i) => i.status === 'failed');
      const next = coming[0];
      return `${plural(coming.length, 'inspection')} coming up${next ? `; next is ${next.type.toLowerCase()} at ${short(next.project)} on ${weekdayName(next.date)}` : ''}${failed.length ? `. ${failed.length} failed recently` : ''}.`;
    }
    case 'pulse': {
      if (data.basis === 'sales') {
        const shop = data.shop!;
        const best = shop.top[0];
        const next = shop.toShip ? `${plural(shop.toShip, 'order')} to ship today` : shop.booked ? `${plural(shop.booked, 'appointment')} on the book today` : shop.ready ? `${plural(shop.ready, 'car')} ready for pickup` : shop.low ? `${plural(shop.low, 'thing')} running low` : '';
        return `${shopLine(data, today)}${best ? ` ${best.name} is your best seller.` : ''}${next ? ` ${next.charAt(0).toUpperCase()}${next.slice(1)}.` : ''}`;
      }
      const change = data.prevBilled ? Math.round(((data.billed - data.prevBilled) / data.prevBilled) * 100) : null;
      // "This month's billing is", "Last year's billing was", "Q3 2026 billing was", "Billing over the last 30 days was".
      const named = data.period.label;
      const running = named.startsWith('this ');
      const subject = named.startsWith('the ') ? `Billing over ${named}`
        : `${named.charAt(0).toUpperCase()}${named.slice(1)}${running || named.startsWith('last ') ? "'s" : ''} billing`;
      const billing = `${subject} ${running ? 'is' : 'was'} ${money(data.billed)}${change === null ? '' : `, ${Math.abs(change) < 2 ? 'level with' : `${change >= 0 ? 'up' : 'down'} ${Math.abs(change)}% on`} ${data.prevLabel}`}`;
      return `${billing}. ${money(data.owed)} is open in legacy billing records, and ${data.behind ? `${plural(data.behind, 'job')} ${data.behind === 1 ? 'is' : 'are'} behind` : 'every job is on schedule'}.`;
    }
    case 'top_items': {
      const best = data.items[0];
      const running = data.period.from <= today && today <= data.period.to;
      if (!best) return `Nothing sold ${sellingWhen(data.period.label, false)} yet.`;
      const share = data.total ? Math.round((best.revenue / data.total) * 100) : 0;
      const vs = against(best.likeUnits, best.prevUnits, data.compare.label);
      const second = data.items[1];
      return `${best.name} led ${sellingWhen(data.period.label, running)}: ${Math.round(best.units)} sold for ${money(best.revenue)}, ${share}% of your ${money(data.total)}${vs ? `, ${vs}` : ''}.${second ? ` ${second.name} came next.` : ''}`;
    }
    case 'orders': {
      const day = data.period.label;
      const packed = data.due.filter((o) => o.fulfillment === 'packed').length;
      const toPack = data.due.length - packed;
      const late = data.late.length ? ` ${plural(data.late.length, 'order')} from before ${data.late.length === 1 ? 'is' : 'are'} late.` : '';
      if (!data.due.length) {
        const next = data.next ? ` ${plural(data.next.count, 'order')} ${data.next.count === 1 ? 'ships' : 'ship'} ${shortDay(data.next.date)}.` : '';
        return `${data.shipped ? `Everything due ${day} has shipped.` : `Nothing ships ${day}.`}${late}${next}`;
      }
      return `${plural(data.due.length, 'order')} ${data.due.length === 1 ? 'ships' : 'ship'} ${day}: ${packed ? `${packed} packed, ` : ''}${toPack} still to pack.${late}`;
    }
    case 'stock': {
      const short = data.items.filter((i) => i.state !== 'ok');
      if (!short.length) return `Everything is above its reorder point (${plural(data.items.length, 'item')}).`;
      const out = short.filter((i) => i.state === 'out');
      const worst = short.find((i) => i.state === 'low') ?? short[0]!;
      const amount = (i: typeof worst) => `${fmtQty(i.onHand)}${i.unit ? ` ${unitWord(i.unit, i.onHand)}` : ''}`;
      return `${plural(short.length, 'thing')} ${short.length === 1 ? 'is' : 'are'} at or below ${short.length === 1 ? 'its' : 'their'} reorder point${out.length ? `, ${out.length} out` : ''}. ${worst.name.split(',')[0]} is lowest: ${amount(worst)} left${worst.reorderAt !== null ? `, reorder at ${fmtQty(worst.reorderAt)}` : ''}.`;
    }
    case 'work_orders': {
      if (!data.items.length) return plan.focus ? `Nothing of ${short(plan.focus.name)}'s is in the shop.` : 'Nothing is in the shop right now.';
      if (plan.focus) {
        const w = data.items[0]!;
        return `${possessive(w.customer)} ${w.subject} is ${STATUS_SAID[w.status]}${w.amount ? `, ${money(w.amount)} on the ticket` : ''}.`;
      }
      const inBay = data.items.filter((w) => w.status === 'in_bay');
      const ready = data.items.filter((w) => w.status === 'ready');
      const parts = data.items.filter((w) => w.status === 'waiting_parts');
      const first = inBay.length ? `${plural(inBay.length, 'car')} in the bays${inBay.length <= 2 ? `: the ${inBay.map((w) => w.subject).join(' and the ')}` : ''}.` : 'The bays are empty.';
      const readySaid = ready.length === 1 ? ` ${possessive(ready[0]!.customer)} ${ready[0]!.subject} is ready for pickup` : ready.length ? ` ${plural(ready.length, 'car')} ready for pickup` : '';
      const partsSaid = parts.length ? `${readySaid ? ', and' : ''} ${plural(parts.length, 'car')} waiting on parts` : '';
      return `${first}${readySaid}${partsSaid}${readySaid || partsSaid ? '.' : ''}`;
    }
    case 'appointments': {
      const day = data.period.label;
      const whose = plan.focus ? `${short(plan.focus.name)} has ` : '';
      const next = data.next ? ` The next ${plan.focus ? 'one ' : ''}is ${shortDay(data.next.date)}${data.next.count > 1 ? `, with ${data.next.count} on the book` : ''}.` : '';
      if (!data.kept) return `${plan.focus ? `${whose}nothing` : 'Nothing is'} on the book ${day}${data.noShows || data.cancelled ? ` (${offTheBook(data)})` : ''}.${next}`;
      const worth = data.value ? `, worth ${money(data.value)}` : '';
      const off = data.noShows || data.cancelled ? ` ${offTheBook(data, true)}.` : '';
      if (data.period.from === data.period.to) {
        // A day: how many, how many are done, and who is up next.
        const open = data.items.filter((a) => a.status === 'booked' || a.status === 'confirmed' || a.status === 'arrived');
        const done = data.kept - open.length;
        const up = open[0];
        const upSaid = up ? ` ${done ? 'Next' : 'First'} is ${[up.customer || up.service, up.time ? `at ${clock(up.time)}` : ''].filter(Boolean).join(' ')}${up.customer ? `, ${up.service}` : ''}${up.staff ? ` with ${up.staff}` : ''}.` : '';
        return `${whose || ''}${plural(data.kept, 'appointment')} ${whose ? '' : `${data.kept === 1 ? 'is' : 'are'} on the book `}${day}${worth}${done && open.length ? `: ${done} done, ${open.length} to go` : ''}.${upSaid}${off}`;
      }
      const fullest = [...data.days].sort((a, b) => b.count - a.count)[0];
      const lead = data.staff[0];
      const fullSaid = fullest && data.days.length > 1 ? ` ${weekdayName(fullest.date)} is the fullest, with ${fullest.count}.` : '';
      const leadSaid = lead && data.staff.length > 1 ? ` ${lead.name} has the most: ${lead.count}.` : '';
      return `${whose || ''}${plural(data.kept, 'appointment')} ${whose ? '' : `${data.kept === 1 ? 'is' : 'are'} on the book `}${day}${worth}.${fullSaid}${leadSaid}${off}`;
    }
    case 'customer_prices': return customerLine(data);
    case 'item_prices': return itemPricesLine(data, today);
    case 'item_costs': return costsLine(data);
    case 'replay': return replayLine(data);
  }
}

/** "14:30" as people say it: "2:30 pm"; "09:00" is "9 am". Anything that is not a clock time is said as it was kept. */
export function clock(time: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(time);
  if (!m) return time;
  const h = Number(m[1]);
  return `${h % 12 || 12}${m[2] === '00' ? '' : `:${m[2]}`} ${h < 12 ? 'am' : 'pm'}`;
}

/** "1 no-show, 2 cancelled": what fell off the book. */
function offTheBook(data: Extract<AnswerData, { kind: 'appointments' }>, sentence = false): string {
  const said = [data.noShows ? plural(data.noShows, 'no-show') : '', data.cancelled ? `${data.cancelled} cancelled` : ''].filter(Boolean).join(', ');
  return sentence ? `${said.charAt(0).toUpperCase()}${said.slice(1)}` : said;
}

// ---------------------------------------------------------------------------------------------------------------------
// Price memory (price-memory.ts): every price said to the cent, as it was charged.

const ago = (date: string, today: string) => { const d = daysFrom(date, today); return d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };

function customerLine(data: CustomerPricesData): string {
  if (!data.customer) return data.fits ? `${plural(data.choices.length, 'customer')} fit that name. Which one?` : "I can't find that customer. Which one do you mean?";
  const who = data.customer.name;
  const when = data.period ? ` ${sellingWhen(data.period.label, false)}` : '';
  const [last, ...before] = data.times;
  if (!last) return `No sales to ${who} on record${when}.`;
  const verb = last.source === 'quote' ? 'quoted' : 'charged';
  const state = last.source === 'quote' ? `, ${STATUS_SAID[last.status] ?? last.status}` : last.status === 'open' ? ', still owed' : '';
  const others = before.length ? `${plural(before.length, 'time')} before that${when}.` : `The only time on record${when}.`;
  if (data.items.length) {
    // One thing they bought: its price this time, and how the same thing stood the times before.
    const line = last.lines[0]!;
    const each = last.source === 'sale' && line.quantity !== 1 ? ` each for ${fmtQty(line.quantity)}` : ' for';
    const head = `Last time, on ${shortDay(last.date)}, you ${verb} ${who} ${moneyExact(line.unitPrice)}${each} ${line.item}${state}.`;
    const earlier = before.flatMap((t) => t.lines.filter((l) => l.item === line.item).map((l) => ({ date: t.date, price: l.unitPrice })));
    const prev = earlier[0];
    if (!prev) return `${head} ${others}`;
    const other = earlier.find((e) => e.price !== line.unitPrice);
    if (!other) return `${head} The same as the ${plural(earlier.length, 'time')} before.`;
    if (prev.price === line.unitPrice) return `${head} The same as the time before; it was ${moneyExact(other.price)} on ${shortDay(other.date)}.`;
    return `${head} ${prev.price < line.unitPrice ? 'Up' : 'Down'} from ${moneyExact(prev.price)} on ${shortDay(prev.date)}.`;
  }
  const what = last.lines.length === 1 ? ` for ${last.lines[0]!.item}` : last.lines.length ? ` for ${plural(last.lines.length, 'item')}` : '';
  return `Last time, on ${shortDay(last.date)}, you ${verb} ${who} ${moneyExact(last.total)}${what}${state}. ${others}`;
}

function itemPricesLine(data: ItemPricesData, today: string): string {
  if (data.asked && !data.items.length) return "I can't find that among what you've sold.";
  if (data.items.length === 1) return oneItemLine(data, data.items[0]!, today);
  const names = data.items.map((i) => i.name);
  if (data.asked) return `${plural(names.length, 'thing')} you sell fit that: ${listed(names)}. Which one?`;
  const period = data.period;
  const changed = data.items.filter((i) => i.lanes[0]!.spans.slice(1).some((s) => !period || (s.from >= period.from && s.from <= period.to))).map((i) => i.name);
  const since = period ? sellingWhen(period.label, false) : data.recordsFrom ? `since your sales on record begin, ${shortDay(data.recordsFrom)}` : 'on record';
  const sides = data.items.filter((i) => i.lanes.length > 1).length;
  const head = changed.length ? `${plural(changed.length, 'price')} of your ${data.items.length} changed ${since}: ${listed(changed)}.` : `None of your ${plural(data.items.length, 'price')} has changed ${since}.`;
  return `${head}${sides ? ` ${plural(sides, 'item')} also ${sides === 1 ? 'sells' : 'sell'} at a second price at the same time.` : ''}`;
}

function oneItemLine(data: ItemPricesData, item: ItemPricesData['items'][number], today: string): string {
  const spans = item.lanes[0]!.spans;
  const now = spans.at(-1)!;
  const changes = spans.slice(1);
  const period = data.period;
  const inPeriod = period ? changes.filter((s) => s.from >= period.from && s.from <= period.to) : changes;
  const first = spans[0]!.from;
  let line: string;
  if (!changes.length) line = `${item.name} is ${moneyExact(now.price)}, the same since ${first === data.recordsFrom ? `${shortDay(first)}, as far back as your sales go` : `its first sale on ${shortDay(first)}`}.`;
  else if (!inPeriod.length) line = `No change ${sellingWhen(period!.label, false)}: ${item.name} has been ${moneyExact(now.price)} since ${shortDay(now.from)}.`;
  else {
    const c = inPeriod.at(-1)!;
    const prev = spans[spans.indexOf(c) - 1]!;
    line = `You ${c.price > prev.price ? 'raised' : 'lowered'} ${item.name} from ${moneyExact(prev.price)} to ${moneyExact(c.price)} on ${shortDay(c.from)}, ${ago(c.from, today)}.`;
    if (c !== now) line += ` It's ${moneyExact(now.price)} now.`;
    else if (changes.length > 1) line += ` ${plural(changes.length, 'change')} on record.`;
  }
  // Another price sold alongside (wholesale beside retail) is said as that, never as a change.
  const side = item.lanes.slice(1).map((l) => `${moneyExact(l.spans.at(-1)!.price)}${l.channels.length ? ` (${l.channels.join(', ')})` : ''}`);
  return side.length ? `${line} It also sells at ${listed(side)} at the same time.` : line;
}

function costsLine(data: ItemCostsData): string {
  if (!data.items.length) return data.asked ? "I can't find that among the things you buy, and SkimpCode keeps no record of past purchases." : 'No costs on file yet.';
  if (data.items.length === 1) {
    const c = data.items[0]!;
    return `${c.name} costs you ${moneyExact(c.cost)} ${c.unit ? `per ${c.unit}` : 'each'} today. That's the only price on file: SkimpCode keeps no record of past purchases, so it can't say whether it has gone up.`;
  }
  return `${data.asked ? `${plural(data.items.length, 'thing')} fit that.` : `What ${plural(data.items.length, 'thing')} cost you today.`} Only today's costs are on file: SkimpCode keeps no record of past purchases, so it can't say whether they have gone up.`;
}

const STATUS_SAID: Readonly<Record<string, string>> = {
  in_bay: 'in the bay', waiting_parts: 'waiting on parts', ready: 'ready for pickup', waiting: 'waiting to go in', scheduled: 'booked in', picked_up: 'picked up',
};
const possessive = (name: string) => (name ? (name.endsWith('s') ? `${name}'` : `${name}'s`) : 'The');
const shortDay = (date: string) => { const [y, m, d] = date.split('-').map(Number); return new Date(y!, m! - 1, d!).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); };
/** 12, 2.5: a quantity as people say it. */
export const fmtQty = (q: number) => (Number.isInteger(q) ? String(q) : q.toFixed(1).replace(/\.0$/, ''));
/** "lb", "cases", "boxes": a unit with its plural when there are several. */
export function unitWord(unit: string, q: number): string {
  if (q === 1 || /^(?:lb|lbs|oz|qt|gal|kg|g|ml|l|each|ea)$/i.test(unit)) return unit;
  return /(?:s|x|ch|sh)$/.test(unit) ? `${unit}es` : `${unit}s`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Replay (replay/engine.ts): the last 12 months rerun with one rule changed.

/** "1 in 10 jobs" for a tenth-step guess, "15% of jobs" otherwise. */
function loseWords(lose: number): string {
  if (lose <= 0) return 'no jobs';
  const tenths = Math.round(lose * 10);
  return Math.abs(lose * 10 - tenths) < 0.01 ? `${tenths} in 10 jobs` : `${Math.round(lose * 100)}% of jobs`;
}

function replayLine(data: ReplayData): string {
  const line = replayResult(data);
  // What it rests on, said first when the records are thin ("Based on 312 sales over 3 months.").
  return data.basis && data.basis.records && data.basis.months < 12 ? `${data.basis.text} ${line}` : line;
}

function replayResult(data: ReplayData): string {
  const { real, replay } = data.lowest;
  const net = data.totals.replay.net - data.totals.real.net;
  const ended = net ? ` You would have finished the year ${money(Math.abs(net))} ${net > 0 ? 'ahead' : 'behind'}.` : '';
  const rule = data.rule;
  const lower = replay.amount === real.amount ? '' : ` Your lowest point would have been ${money(replay.amount)} instead of ${money(real.amount)}.`;
  if (data.basis?.kind === 'sales' && !data.basis.records) return 'There are no sales in the last 12 months to replay yet.';
  if (rule.id === 'drop_slow_items' || (rule.id === 'drop_worst_jobs' && data.basis?.kind === 'sales')) {
    const n = data.dropped.length;
    if (!n) return 'There are not enough different items sold to replay yet.';
    const names = data.dropped.slice(0, 3).map((d) => d.name).join(', ');
    if (!net && !lower) return `Without ${n === 1 ? 'your slowest item' : `your ${n} slowest items`} (${names}) your last 12 months would have come out the same.`;
    return `Without ${n === 1 ? 'your slowest item' : `your ${n} slowest items`} (${names}),${ended ? ended.replace(' You would', ' you would') : ' nothing would have changed.'}${lower}`;
  }
  if (rule.id === 'no_show_deposits') {
    if (!net) return 'No-show deposits would not have changed your last 12 months.';
    return `Taking ${rule.percent}% no-show deposits, you would have kept about ${money(net)} more over the year.${lower} How many no-shows there are is a guess, and the slider changes it.`;
  }
  if (rule.id === 'close_slow_day') {
    if (!data.dropped.length) return 'Your records have no daily sales, so there is no slowest day to close.';
    const days = data.dropped.map((d) => d.name).join(' and ');
    return `Closed on ${days},${ended ? ended.replace(' You would', ' you would') : ' your year would have come out the same.'}${lower} That counts every sale on ${days} as lost; the slider lets some come back another day.`;
  }
  if (rule.id === 'raise_prices' && data.basis?.kind === 'sales') {
    const nets = (data.range ?? []).map((p) => p.net - data.totals.real.net);
    const lo = nets.length ? Math.min(...nets) : net;
    const hi = nets.length ? Math.max(...nets) : net;
    const span = (a: number, b: number) => (Math.round(a) === Math.round(b) ? `about ${money(a)}` : `about ${money(a)} to ${money(b)}`);
    const what = rule.item ? `${rule.item} prices` : 'prices';
    const finish = lo > 0 ? ` The year would finish ${span(lo, hi)} ahead.` : hi < 0 ? ` The year would finish ${span(-hi, -lo)} behind.` : ' Whether the year finishes ahead depends on how many sales you lose.';
    return `Raising ${what} ${rule.percent}% (my guess is you'd lose ${Math.round(rule.lose * 100)}% of those sales, and the slider changes it).${finish}`;
  }
  if (rule.id === 'deposits') {
    if (replay.amount === real.amount && !net) return `Taking ${rule.percent}% deposits, your last 12 months would have come out the same.`;
    if (replay.amount === real.amount) return `Taking ${rule.percent}% deposits, your lowest point would not have changed.${ended}`;
    return `Taking ${rule.percent}% deposits, your lowest month would have been ${money(replay.amount)} instead of ${money(real.amount)}.${ended}`;
  }
  if (rule.id === 'raise_prices') {
    // A guess about customers, never one number: the range comes from running the same year at other guesses.
    const range = data.range ?? [];
    const lows = range.length ? range.map((p) => p.lowest.amount) : [replay.amount];
    const nets = range.map((p) => p.net - data.totals.real.net);
    const span = (a: number, b: number) => (Math.round(a) === Math.round(b) ? `about ${money(a)}` : `about ${money(a)} to ${money(b)}`);
    const guess = `my guess is you'd lose ${loseWords(rule.lose)}, and the slider changes it`;
    const lo = Math.min(...nets);
    const hi = Math.max(...nets);
    const finish = !nets.length ? ''
      : lo > 0 ? ` The year would finish ${span(lo, hi)} ahead.`
      : hi < 0 ? ` The year would finish ${span(-hi, -lo)} behind.`
      : ' Whether the year finishes ahead depends on how many jobs you lose.';
    return `Raising prices ${rule.percent}% (${guess}), your lowest month would have been ${span(Math.min(...lows), Math.max(...lows))} instead of ${money(real.amount)}.${finish}`;
  }
  const n = data.dropped.length;
  if (!n) return 'There are no billed jobs with costs to replay yet.';
  const jobs = n === 1 ? 'your worst job' : `your ${n} worst jobs`;
  if (replay.amount === real.amount && !net) return `Without ${jobs} your last 12 months would have come out the same.`;
  const low = replay.amount > real.amount
    ? `your lowest month would have been ${money(replay.amount)} instead of ${money(real.amount)}`
    : `your lowest month would have been ${money(replay.amount)}, not ${money(real.amount)}`;
  return `Without ${jobs}, ${low}.${ended}`;
}
