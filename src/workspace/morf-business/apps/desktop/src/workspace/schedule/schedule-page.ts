/**
 * The week as a printed page, in the business's chosen style (schedule-styles.ts): what Export PDF keeps and what the
 * board's Preview shows. Pure: a standalone page with no script, in the brand's colour toned for white paper.
 *
 *  - Grid: people down, days across, each person's hours at the end (landscape).
 *  - Timeline: one row a day, each shift a bar across the hours, named (landscape).
 *  - Roster: a card for each day, who works when, in order (portrait).
 *  - Poster: big type for the wall: the days as columns, names large (landscape).
 */
import { brandTone, type BusinessBrand } from '../../lib/business-brand';
import { DEFAULT_SCHEDULE_STYLE, type ScheduleStyleId } from './schedule-styles';
import {
  breakOf, breakText, clockText, closedOn, dayLabel, DAY_NAMES, displayRange, endOnDay, endsNextDay, hoursOn, hoursText, minutesByPerson, sameName, shortClock, sorted,
  TIME_OFF_WORDS, timeOffOn, weekDays, weekLabel, type ClosedDay, type Shift, type TimeOff, type WeekHours,
} from './shifts';

export interface SchedulePage {
  readonly businessName: string;
  readonly brand: BusinessBrand | null;
  readonly monday: string;
  readonly people: readonly string[];
  /** The week's shifts. */
  readonly shifts: readonly Shift[];
  readonly hours: WeekHours | null;
  readonly style?: ScheduleStyleId | null;
  /** Time off and closed days, shown on the page. Pay and costs are never printed: the page is for the staff. */
  readonly timeOff?: readonly TimeOff[];
  readonly closed?: readonly ClosedDay[];
}

/** "9:00 AM – 5:00 PM", "10:00 PM – 6:00 AM (next day)". */
const times = (s: Shift): string => `${esc(clockText(s.start))} – ${esc(clockText(s.end))}${endsNextDay(s) ? ' (next day)' : ''}`;
const shortTimes = (s: Shift): string => `${esc(shortClock(s.start))}–${esc(shortClock(s.end))}${endsNextDay(s) ? ' (next day)' : ''}`;
/** " · 30m break", or nothing. */
const breakNote = (s: Shift): string => (breakOf(s) ? ` · ${esc(breakText(breakOf(s)))}` : '');
/** The day's heading note: a closed day's name, or the opening hours. */
function dayNote(page: SchedulePage, d: string, short = false): string {
  const shut = closedOn(page.closed, d);
  if (shut) return `Closed: ${esc(shut.name)}`;
  const h = hoursOn(page.hours, d);
  return h === null ? 'Closed' : h ? (short ? `${esc(shortClock(h[0]))}–${esc(shortClock(h[1]))}` : `${esc(clockText(h[0]))} – ${esc(clockText(h[1]))}`) : '';
}
/** Who is off on a day: "Maria (Vacation)". */
const offOn = (page: SchedulePage, d: string): string[] =>
  page.people.flatMap((p) => { const t = timeOffOn(page.timeOff, p, d); return t ? [`${p} (${TIME_OFF_WORDS[t.kind]}${t.hours ? `, ${hoursText(t.hours * 60)}` : ''})`] : []; });

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Which way each style prints. */
export const scheduleLandscape = (style: ScheduleStyleId): boolean => style !== 'roster';

const BASE = `
*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{color:#1d1d1f;font:12px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",Helvetica,Arial,sans-serif;font-variant-numeric:tabular-nums}
.page{position:relative;padding:40px 44px 32px;min-height:100vh;display:flex;flex-direction:column;gap:18px}
.page::before{content:"";position:absolute;top:0;left:0;right:0;height:6px;background:var(--accent)}
.top{display:flex;justify-content:space-between;align-items:flex-end;gap:24px}
.top h1{margin:0;font-size:22px;font-weight:700;letter-spacing:-0.02em;color:var(--ink)}
.top .who{display:flex;align-items:center;gap:12px}
.logo{display:block;max-width:160px;max-height:44px;object-fit:contain}
.muted{color:#6e6e73}
.biz{font-weight:600;font-size:13px}
.sum{text-align:right;color:#6e6e73;font-size:11.5px}
.sum b{display:block;color:#1d1d1f;font-size:15px}
.foot{margin-top:auto;padding-top:10px;border-top:1px solid #e8e8ed;display:flex;justify-content:space-between;color:#6e6e73;font-size:10.5px}
`;

const STYLE_CSS: Readonly<Record<ScheduleStyleId, string>> = {
  grid: `
table{width:100%;border-collapse:collapse;table-layout:fixed}
th,td{border:1px solid #d2d2d7;padding:7px 8px;vertical-align:top;text-align:left}
thead th{font-size:11px;font-weight:650;background:var(--tint);color:#1d1d1f}
thead th small{display:block;font-weight:400;color:#6e6e73}
tbody th{font-weight:600;width:15%;background:#fafafa}
tbody tr:nth-child(even) td{background:#fbfbfd}
.s{margin-bottom:5px;padding:3px 6px;border-left:3px solid var(--accent);background:var(--tint);border-radius:3px;font-size:11px}
.s small{display:block;color:#6e6e73}
.to{margin-bottom:5px;padding:3px 6px;border-radius:3px;font-size:11px;color:#6e6e73;background:repeating-linear-gradient(135deg,#f5f5f7 0 6px,#fff 6px 12px);font-style:italic}
.n{text-align:right;width:8%;font-weight:600}
td.off{color:#737378;background:repeating-linear-gradient(135deg,#f5f5f7 0 6px,#fff 6px 12px)}`,
  timeline: `
.tl{display:grid;gap:6px}
.tl__axis,.tl__row{display:grid;grid-template-columns:110px minmax(0,1fr);align-items:stretch}
.tl__axis div:last-child{position:relative;height:16px;border-bottom:1px solid #d2d2d7}
.tl__axis span{position:absolute;top:0;transform:translateX(-50%);color:#6e6e73;font-size:10px}
.tl__day{padding:8px 10px 8px 0;font-weight:650}
.tl__day small{display:block;font-weight:400;color:#6e6e73;font-size:10.5px}
.tl__track{position:relative;min-height:38px;border-bottom:1px solid #e8e8ed;background-image:repeating-linear-gradient(90deg,#f0f0f3 0 1px,transparent 1px var(--hour))}
.tl__open{position:absolute;top:0;bottom:0;background:var(--tint)}
.tl__bar{position:absolute;height:24px;padding:3px 7px;border-radius:5px;background:var(--accent);color:var(--on);font-size:10.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl__bar small{font-weight:400;opacity:0.9}
.tl__closed{align-self:center;color:#737378;font-style:italic}`,
  roster: `
.ro{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.ro__day{border:1px solid #d2d2d7;border-radius:10px;overflow:hidden;break-inside:avoid}
.ro__day h2{margin:0;padding:9px 12px;background:var(--tint);font-size:13px;display:flex;justify-content:space-between;color:var(--ink)}
.ro__day h2 small{color:#6e6e73;font-weight:400;font-size:11px}
.ro__day ul{list-style:none;margin:0;padding:6px 12px 10px}
.ro__day li{display:grid;grid-template-columns:118px minmax(0,1fr);gap:10px;padding:6px 0;border-bottom:1px solid #f0f0f3}
.ro__day li:last-child{border-bottom:0}
.ro__day li b{font-weight:600}
.ro__day li small{color:#6e6e73}
.ro__none{padding:10px 12px;color:#737378;font-style:italic}
.ro__hours{grid-column:1 / -1;border:1px solid #d2d2d7;border-radius:10px;padding:10px 12px;display:flex;flex-wrap:wrap;gap:6px 18px}
.ro__hours span b{font-weight:600}
.ro__off{padding:0 12px 10px;color:#6e6e73;font-size:11px;font-style:italic}`,
  poster: `
.page{padding:34px 36px 26px}
.top h1{font-size:40px;font-weight:800;text-transform:uppercase;letter-spacing:0.01em}
.po{flex:1;display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px}
.po__day{display:flex;flex-direction:column;border-radius:12px;overflow:hidden;border:2px solid #1d1d1f}
.po__day h2{margin:0;padding:10px 8px;background:#1d1d1f;color:#fff;text-align:center;font-size:20px;font-weight:800;text-transform:uppercase;letter-spacing:0.04em}
.po__day h2 small{display:block;font-size:12px;font-weight:500;letter-spacing:0;text-transform:none;opacity:0.85}
.po__day ul{list-style:none;margin:0;padding:8px;display:grid;gap:8px}
.po__day li{padding:8px;border-radius:8px;background:var(--tint);border-left:5px solid var(--accent)}
.po__day li b{display:block;font-size:17px;font-weight:800;line-height:1.15}
.po__day li span{display:block;font-size:13px;font-weight:600}
.po__day li small{display:block;color:#6e6e73;font-size:11px}
.po__closed{margin:auto;padding:16px 8px;color:#737378;font-size:15px;font-weight:700;text-transform:uppercase}`,
};

function head(page: SchedulePage, withLogo: boolean, title: string, total: number, people: number): string {
  return `<header class="top"><div><div class="who">${withLogo && page.brand?.logo ? `<img class="logo" src="${esc(page.brand.logo)}" alt="${esc(page.businessName || 'Logo')}">` : ''}${page.businessName ? `<span class="biz">${esc(page.businessName)}</span>` : ''}</div><h1>${esc(title)}</h1></div>
<div class="sum"><b>${esc(hoursText(total))}</b>${people} ${people === 1 ? 'person' : 'people'} on the schedule</div></header>`;
}

function grid(page: SchedulePage, days: readonly string[], totals: Map<string, number>): string {
  const th = days.map((d) => {
    return `<th>${esc(dayLabel(d))}<small>${dayNote(page, d)}</small></th>`;
  }).join('');
  const rows = page.people.map((p) => {
    const cells = days.map((d) => {
      const mine = sorted(page.shifts.filter((s) => s.day === d && sameName(s.person, p)));
      const closed = hoursOn(page.hours, d) === null || closedOn(page.closed, d) !== null;
      const off = timeOffOn(page.timeOff, p, d);
      const offLine = off ? `<div class="to">${esc(TIME_OFF_WORDS[off.kind])}${off.hours ? `, ${esc(hoursText(off.hours * 60))}` : ''}</div>` : '';
      return `<td${closed && !mine.length ? ' class="off"' : ''}>${offLine}${mine.map((s) => `<div class="s">${times(s)}${s.role || breakOf(s) ? `<small>${esc(s.role)}${s.role ? breakNote(s) : esc(breakOf(s) ? breakText(breakOf(s)) : '')}</small>` : ''}</div>`).join('')}</td>`;
    }).join('');
    return `<tr><th scope="row">${esc(p)}</th>${cells}<td class="n">${esc(hoursText(totals.get(p) ?? 0))}</td></tr>`;
  }).join('');
  return `<table><thead><tr><th>Staff</th>${th}<th class="n">Hours</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function timeline(page: SchedulePage, days: readonly string[]): string {
  const [from, to] = displayRange(page.shifts, page.hours, days);
  const span = Math.max(60, to - from);
  const pct = (m: number) => `${(((m - from) / span) * 100).toFixed(3)}%`;
  const ticks: string[] = [];
  for (let m = Math.ceil(from / 60) * 60; m <= to; m += 60) ticks.push(`<span style="left:${pct(m)}">${esc(shortClock(m))}</span>`);
  const rows = days.map((d) => {
    const open = hoursOn(page.hours, d);
    const mine = sorted(page.shifts.filter((s) => s.day === d));
    // Each person keeps one lane for the day, so two shifts of theirs sit on one line.
    const lanes = [...new Set(mine.map((s) => s.person.toLowerCase()))];
    const height = Math.max(38, lanes.length * 28 + 10);
    const bars = mine.map((s) => {
      const lane = lanes.indexOf(s.person.toLowerCase());
      const width = Math.max(15, Math.min(to, endOnDay(s)) - s.start);
      return `<div class="tl__bar" style="left:${pct(s.start)};width:calc(${((width / span) * 100).toFixed(3)}% - 2px);top:${5 + lane * 28}px">${esc(s.person)} <small>${shortTimes(s)}${s.role ? ` · ${esc(s.role)}` : ''}${breakNote(s)}</small></div>`;
    }).join('');
    const shade = open ? `<div class="tl__open" style="left:${pct(Math.max(from, open[0]))};width:${(((Math.min(to, open[1]) - Math.max(from, open[0])) / span) * 100).toFixed(3)}%"></div>` : '';
    const shut = closedOn(page.closed, d);
    const body = (open === null || shut) && !mine.length ? `<div class="tl__closed">${shut ? `Closed: ${esc(shut.name)}` : 'Closed'}</div>` : `<div class="tl__track" style="min-height:${height}px">${shade}${bars}</div>`;
    return `<div class="tl__row"><div class="tl__day">${esc(DAY_NAMES[new Date(`${d}T00:00:00Z`).getUTCDay()]!)}<small>${esc(dayLabel(d))}</small></div>${body}</div>`;
  }).join('');
  return `<div class="tl" style="--hour:calc(100% / ${(span / 60).toFixed(3)})"><div class="tl__axis"><div></div><div>${ticks.join('')}</div></div>${rows}</div>`;
}

function roster(page: SchedulePage, days: readonly string[], totals: Map<string, number>): string {
  const cards = days.map((d) => {
    const open = hoursOn(page.hours, d);
    const mine = sorted(page.shifts.filter((s) => s.day === d));
    const list = mine.length
      ? `<ul>${mine.map((s) => `<li><span>${times(s)}</span><span><b>${esc(s.person)}</b>${s.role || breakOf(s) ? ` <small>${s.role ? `· ${esc(s.role)}` : ''}${breakNote(s)}</small>` : ''}</span></li>`).join('')}</ul>`
      : `<p class="ro__none">${closedOn(page.closed, d) || open === null ? 'Closed' : 'Nobody on'}</p>`;
    const off = offOn(page, d);
    const note = dayNote(page, d, true);
    return `<section class="ro__day"><h2>${esc(DAY_NAMES[new Date(`${d}T00:00:00Z`).getUTCDay()]!)}<small>${esc(dayLabel(d))}${note && note !== 'Closed' ? ` · ${note}` : ''}</small></h2>${list}${off.length ? `<p class="ro__off">Off: ${esc(off.join(', '))}</p>` : ''}</section>`;
  }).join('');
  const hours = page.people.map((p) => `<span><b>${esc(p)}</b> ${esc(hoursText(totals.get(p) ?? 0))}</span>`).join('');
  return `<div class="ro">${cards}${hours ? `<div class="ro__hours">${hours}</div>` : ''}</div>`;
}

function poster(page: SchedulePage, days: readonly string[]): string {
  return `<div class="po">${days.map((d) => {
    const mine = sorted(page.shifts.filter((s) => s.day === d));
    const open = hoursOn(page.hours, d);
    const list = mine.length
      ? `<ul>${mine.map((s) => `<li><b>${esc(s.person)}</b><span>${shortTimes(s)}</span>${s.role || breakOf(s) ? `<small>${esc(s.role)}${s.role ? breakNote(s) : esc(breakOf(s) ? breakText(breakOf(s)) : '')}</small>` : ''}</li>`).join('')}</ul>`
      : `<p class="po__closed">${closedOn(page.closed, d) ? esc(closedOn(page.closed, d)!.name) : open === null ? 'Closed' : 'Off'}</p>`;
    return `<section class="po__day"><h2>${esc(DAY_NAMES[new Date(`${d}T00:00:00Z`).getUTCDay()]!.slice(0, 3))}<small>${esc(dayLabel(d))}</small></h2>${list}</section>`;
  }).join('')}</div>`;
}

/** The week as a printed page, in its style. `withLogo: false` leaves the logo off (a page too big to print). */
export function schedulePageHtml(page: SchedulePage, withLogo = true): string {
  const style = page.style ?? DEFAULT_SCHEDULE_STYLE;
  const days = weekDays(page.monday);
  const totals = minutesByPerson(page.shifts);
  const total = [...totals.values()].reduce((a, b) => a + b, 0);
  const tone = page.brand?.accent ? brandTone(page.brand.accent, 'light') : null;
  const accent = tone?.fill ?? '#1d1d1f';
  const vars = `:root{--accent:${accent};--ink:${tone?.ink ?? '#1d1d1f'};--on:${tone?.on ?? '#ffffff'};--tint:color-mix(in srgb,${accent} 9%,#ffffff)}`;
  const title = `Schedule, week of ${weekLabel(page.monday)}`;
  const body = style === 'timeline' ? timeline(page, days) : style === 'roster' ? roster(page, days, totals) : style === 'poster' ? poster(page, days) : grid(page, days, totals);
  const at = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page{size:letter ${scheduleLandscape(style) ? 'landscape' : 'portrait'};margin:0}${vars}${BASE}${STYLE_CSS[style]}
</style></head><body><main class="page" data-style="${style}">
${head(page, withLogo, title, total, page.people.length)}
${body}
<footer class="foot"><span>${esc(page.businessName)}</span><span>Printed ${esc(at)} · ${esc(String(page.shifts.length))} shift${page.shifts.length === 1 ? '' : 's'}</span></footer>
</main></body></html>`;
}
