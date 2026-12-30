/**
 * The pay sheet out of Morf: a printable page kept as a PDF, and a CSV for the owner's payroll service, both in the
 * business's Documents folder (shared/business-files.ts: the same `save` and `savePdf` paths the invoice maker uses).
 * That is all that leaves the sheet: Morf pays no one and moves no money; the owner pays through their payroll service
 * or bank.
 */
import { brandTone, type BusinessBrand } from '../../lib/business-brand';
import { money } from '../../invoices/model';
import { GROSS_LABEL, hours, overtimeWords, PAY_PROMISE, paySheetCsv, rateWords, sheetFileStem, showDay, stubsFileStem, type PaySheet, type SheetRow } from './pay-model';
import type { PaidMark } from './payroll-book';

/** The folder the sheet is kept in. */
export const PAYROLL_FOLDER = 'documents' as const;

export interface SheetLook {
  readonly businessName: string;
  readonly brand: BusinessBrand | null;
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The sheet as a standalone printable page (no script), as the invoice is printed. */
export function paySheetDocument(sheet: PaySheet, look: SheetLook, mark: PaidMark | null = null): string {
  const brand = look.brand;
  const name = look.businessName || brand?.name || '';
  const tone = brand?.accent ? brandTone(brand.accent, 'light') : null;
  const more = sheet.extended;
  const rows = sheet.rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="n">${hours(r.regularMinutes)}</td><td class="n">${hours(r.overtimeMinutes)}</td>${more ? `<td class="n">${hours(r.doubleMinutes)}</td>` : ''}<td>${esc(rateWords(r))}</td><td class="n">${r.gross === null ? `<span class="muted">${esc(r.missing ?? '')}</span>` : money(r.gross)}</td>${more ? `<td class="n">${r.net === null ? '' : money(r.net)}</td>` : ''}</tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(sheetFileStem(sheet.period))}</title><style>
body{font:13px/1.45 -apple-system,Helvetica,Arial,sans-serif;color:#1d1d1f;margin:44px}
h1{font-size:24px;margin:0 0 4px}.muted{color:#6e6e73}.top{display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:18px}
table{width:100%;border-collapse:collapse;margin:16px 0}th{text-align:left;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#6e6e73;border-bottom:1px solid #d2d2d7;padding:6px 0}
td{padding:8px 0;border-bottom:1px solid #ececf0;vertical-align:top}.n{text-align:right;font-variant-numeric:tabular-nums}
.tot{display:flex;justify-content:space-between;font-size:16px;font-weight:700;border-top:1px solid #1d1d1f;padding-top:8px}
.note{margin-top:14px;padding:10px 12px;border:1px solid #d2d2d7;border-radius:8px}
${tone ? `.brand{border-top:6px solid ${tone.fill};padding-top:18px}h1{color:${tone.ink}}` : ''}
.logo{display:block;max-width:170px;max-height:56px;margin-bottom:12px}
</style></head><body${tone ? ' class="brand"' : ''}>
${brand?.logo ? `<img class="logo" src="${esc(brand.logo)}" alt="${esc(name || 'Logo')}">` : ''}
<div class="top"><div><h1>Pay sheet</h1><div class="muted">${esc(name)}</div></div><div class="n"><div>${esc(sheet.period.label)}</div></div></div>
<table><thead><tr><th>Name</th><th class="n">Regular hours</th><th class="n">Overtime hours</th>${more ? '<th class="n">Double hours</th>' : ''}<th>Rate</th><th class="n">Gross pay</th>${more ? '<th class="n">Net before taxes</th>' : ''}</tr></thead><tbody>${rows}</tbody></table>
<div class="tot"><span>Total gross pay</span><span class="n">${money(sheet.total)}</span></div>
<p class="muted">${esc(GROSS_LABEL)}.${sheet.overtime.on ? (more ? ` ${esc(overtimeWords(sheet.overtime))}.` : ` Overtime is paid past ${sheet.overtime.after} hours a week at ${sheet.overtime.times} times the rate.`) : ''}${sheet.complete ? '' : ' People with no rate yet are not counted in the total.'}</p>
${mark ? `<p>Marked paid on ${esc(showDay(mark.on))}.</p>` : ''}
<p class="note">${esc(PAY_PROMISE)} SkimpCode does not withhold or file taxes.</p>
</body></html>`;
}

type Saved = { readonly ok: true; readonly name: string } | { readonly ok: false; readonly say: string };

const filesBridge = () => (typeof window === 'undefined' ? undefined : window.morfBusinessFiles);

/** A printed page into the business's Documents folder: the one place a PDF is saved from. */
async function savePdfPage(sheet: PaySheet, scope: string, file: string, html: string, what: string): Promise<Saved> {
  const files = filesBridge();
  if (!files?.savePdf) return { ok: false, say: "Saving a PDF needs SkimpCode's desktop app." };
  if (!sheet.rows.length) return { ok: false, say: 'Add people to the pay list first.' };
  const name = await files.savePdf(scope, PAYROLL_FOLDER, file, html).catch(() => null);
  return name ? { ok: true, name } : { ok: false, say: `The ${what} couldn't be saved as a PDF. Try again.` };
}

/** Export PDF: the sheet printed into the business's Documents folder. The saved name, or why not. */
export const exportSheetPdf = (sheet: PaySheet, look: SheetLook, scope: string, mark: PaidMark | null = null): Promise<Saved> =>
  savePdfPage(sheet, scope, `${sheetFileStem(sheet.period)}.pdf`, paySheetDocument(sheet, look, mark), 'pay sheet');

// ── Pay stubs: one page a person, in one PDF ─────────────────────────────────────────────────────────────────────

export interface StubInfo {
  /** Gross pay this year up to and including this period, by person. */
  readonly ytd: Readonly<Record<string, number>>;
  readonly mark: PaidMark | null;
}

const line = (label: string, value: string, cls = '') => `<tr${cls ? ` class="${cls}"` : ''}><td>${esc(label)}</td><td class="n">${value}</td></tr>`;
const hoursLine = (label: string, minutes: number, rate: number | null) =>
  `<tr><td>${esc(label)}</td><td class="n">${hours(minutes)}</td><td class="n">${rate === null ? '' : money(rate)}</td><td class="n">${rate === null ? '' : money(Math.round((minutes * rate) / 60))}</td></tr>`;

function stubPage(sheet: PaySheet, r: SheetRow, look: SheetLook, info: StubInfo): string {
  const brand = look.brand;
  const name = look.businessName || brand?.name || '';
  const hourRows: string[] = [];
  if (r.pay.kind === 'salary') hourRows.push(`<tr><td>Salary (${esc(rateWords(r))})</td><td class="n">${hours(r.regularMinutes)}</td><td></td><td class="n">${r.salary === null ? '' : money(r.salary)}</td></tr>`);
  else {
    const roles = r.byRole.filter((b) => b.role);
    if (roles.length) for (const b of r.byRole) hourRows.push(`<tr><td>${esc(b.role || 'Regular')} (all hours)</td><td class="n">${hours(b.minutes)}</td><td class="n">${b.rate === null ? '' : money(b.rate)}</td><td></td></tr>`);
    hourRows.push(hoursLine('Regular hours', r.regularMinutes, roles.length ? null : r.rate));
    if (r.overtimeMinutes || r.overtimeRate !== null) hourRows.push(hoursLine('Overtime hours', r.overtimeMinutes, roles.length ? null : r.overtimeRate));
    if (r.doubleMinutes || r.doubleRate !== null) hourRows.push(hoursLine('Double time hours', r.doubleMinutes, roles.length ? null : r.doubleRate));
  }
  if (r.ptoMinutes) hourRows.push(`<tr><td>Paid time off</td><td class="n">${hours(r.ptoMinutes)}</td><td class="n">${r.rate === null ? '' : money(r.rate)}</td><td class="n">${money(r.ptoPay)}</td></tr>`);
  const pay: string[] = [line('Wages', r.wages === null ? esc(r.missing ?? '') : money(r.wages))];
  if (r.tipsCash) pay.push(line('Tips (cash)', money(r.tipsCash)));
  if (r.tipsCard) pay.push(line('Tips (card)', money(r.tipsCard)));
  if (r.bonus) pay.push(line('Bonus', money(r.bonus)));
  if (r.commission) pay.push(line('Commission', money(r.commission)));
  pay.push(line('Gross pay', r.gross === null ? '' : money(r.gross), 'strong'));
  if (r.reimbursement) pay.push(line('Reimbursements (not taxable)', `+${money(r.reimbursement)}`));
  if (r.deduction) pay.push(line(`Deductions${r.deductionNote ? ` (${r.deductionNote})` : ''}`, `−${money(r.deduction)}`));
  pay.push(line('Net before taxes', r.net === null ? '' : money(r.net), 'strong'));
  return `<section class="stub" data-stub="${esc(r.personId)}">
${brand?.logo ? `<img class="logo" src="${esc(brand.logo)}" alt="${esc(name || 'Logo')}">` : ''}
<div class="top"><div><h1>Pay stub</h1><div class="muted">${esc(name)}</div></div><div class="n"><strong>${esc(r.name)}</strong><div>${esc(sheet.period.label)}</div>${info.mark ? `<div class="muted">Paid ${esc(showDay(info.mark.on))}</div>` : ''}</div></div>
<table><thead><tr><th>Hours</th><th class="n">Hours</th><th class="n">Rate</th><th class="n">Amount</th></tr></thead><tbody>${hourRows.join('')}</tbody></table>
<table><tbody>${pay.join('')}</tbody></table>
<table><tbody>${line('Gross pay this year', money(info.ytd[r.personId] ?? r.gross ?? 0))}${r.pto ? line('Paid time off left', `${hours(r.pto.balance)} hours`) : ''}</tbody></table>
<p class="note">Net before taxes: your payroll service or bank takes any taxes. ${esc(PAY_PROMISE)}</p>
</section>`;
}

/** Every person's pay stub for the period, a page each, as one printable page (no script). */
export function payStubsDocument(sheet: PaySheet, look: SheetLook, info: StubInfo): string {
  const tone = look.brand?.accent ? brandTone(look.brand.accent, 'light') : null;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(stubsFileStem(sheet.period))}</title><style>
body{font:13px/1.45 -apple-system,Helvetica,Arial,sans-serif;color:#1d1d1f;margin:0}
.stub{padding:44px;page-break-after:always;break-after:page}.stub:last-child{page-break-after:auto;break-after:auto}
h1{font-size:22px;margin:0 0 4px}.muted{color:#6e6e73}.top{display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:14px}
table{width:100%;border-collapse:collapse;margin:12px 0}th{text-align:left;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#6e6e73;border-bottom:1px solid #d2d2d7;padding:6px 0}
td{padding:6px 0;border-bottom:1px solid #ececf0}.n{text-align:right;font-variant-numeric:tabular-nums}.strong td{font-weight:700}
.note{margin-top:14px;padding:10px 12px;border:1px solid #d2d2d7;border-radius:8px}.logo{display:block;max-width:170px;max-height:56px;margin-bottom:12px}
${tone ? `.stub{border-top:6px solid ${tone.fill}}h1{color:${tone.ink}}` : ''}
</style></head><body>
${sheet.rows.map((r) => stubPage(sheet, r, look, info)).join('\n')}
</body></html>`;
}

/** Pay stubs: one PDF, a page a person, into the Documents folder. */
export const exportStubsPdf = (sheet: PaySheet, look: SheetLook, scope: string, info: StubInfo): Promise<Saved> =>
  savePdfPage(sheet, scope, `${stubsFileStem(sheet.period)}.pdf`, payStubsDocument(sheet, look, info), 'pay stubs');

/** Export CSV: the sheet for the owner's payroll service, into the same folder. */
export async function exportSheetCsv(sheet: PaySheet, scope: string): Promise<Saved> {
  const files = filesBridge();
  if (!files?.save) return { ok: false, say: "Saving a file needs SkimpCode's desktop app." };
  if (!sheet.rows.length) return { ok: false, say: 'Add people to the pay list first.' };
  const name = await files.save(scope, PAYROLL_FOLDER, `${sheetFileStem(sheet.period)}.csv`, paySheetCsv(sheet)).catch(() => null);
  return name ? { ok: true, name } : { ok: false, say: "The CSV couldn't be saved. Try again." };
}
