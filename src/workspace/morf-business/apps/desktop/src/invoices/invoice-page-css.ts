/**
 * The five invoice styles (invoice-styles.ts), as one stylesheet scoped to `.ipg`. The same text is put in a <style> on
 * the board and in the printed page (InvoicePage.tsx), so what the owner edits is what the customer gets. Paper is white
 * in every look: the colours here are the printed page's, and the brand's colour comes in as `--ipg-accent` (its fill),
 * `--ipg-ink` (as text on white) and `--ipg-on` (text on its fill), all toned by lib/business-brand.ts brandTone.
 *
 * Contrast on white: text #1d1d1f, muted #6e6e73 (5.07:1), faint #737378 (4.72:1). A Letter page is 816 by 1056 points.
 */
export const INVOICE_PAGE_CSS = `
.ipg{--ipg-accent:#1d1d1f;--ipg-ink:#1d1d1f;--ipg-on:#ffffff;--ipg-text:#1d1d1f;--ipg-muted:#6e6e73;--ipg-faint:#737378;--ipg-line:#d2d2d7;--ipg-hair:#e8e8ed;--ipg-zebra:#f5f5f7;
--ipg-tint:color-mix(in srgb,var(--ipg-accent) 8%,#ffffff);
position:relative;box-sizing:border-box;width:100%;min-height:1056px;display:flex;flex-direction:column;gap:30px;padding:60px 64px 44px;
background:#ffffff;color:var(--ipg-text);color-scheme:light;text-align:left;overflow:hidden;
font:400 13px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",Helvetica,Arial,sans-serif;font-variant-numeric:tabular-nums;
-webkit-font-smoothing:antialiased}
.ipg *{box-sizing:border-box}
.ipg h1,.ipg h2,.ipg h3,.ipg p,.ipg dl,.ipg dd,.ipg address{margin:0}
.ipg address{font-style:normal}
.ipg__top{display:flex;justify-content:space-between;align-items:flex-start;gap:32px}
.ipg__from{display:grid;gap:8px;min-width:0;max-width:58%;align-content:start}
.ipg__logo{display:block;max-width:210px;max-height:64px;object-fit:contain;object-position:left center}
.ipg__biz{font-size:17px;font-weight:650;letter-spacing:-0.01em;line-height:1.25}
.ipg__contact{color:var(--ipg-muted);font-size:12px;line-height:1.55;white-space:pre-line;overflow-wrap:anywhere}
.ipg__title{display:grid;gap:6px;justify-items:end;text-align:right}
.ipg__title h1{font-size:36px;font-weight:700;letter-spacing:-0.025em;line-height:1;color:var(--ipg-ink)}
.ipg__no{color:var(--ipg-muted);font-size:13px;font-weight:550;letter-spacing:0.02em}
.ipg__band{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr) minmax(0,1fr);gap:28px;align-items:start}
.ipg__label{display:block;margin-bottom:7px;color:var(--ipg-muted);font-size:10.5px;font-weight:650;letter-spacing:0.08em;text-transform:uppercase}
.ipg__billto{min-width:0;overflow-wrap:anywhere}
.ipg__who{font-size:15px;font-weight:650;line-height:1.3}
.ipg__billto p{color:var(--ipg-muted)}
.ipg__billto p.ipg__who{color:var(--ipg-text)}
.ipg__facts{display:grid;gap:6px}
.ipg__facts div{display:flex;justify-content:space-between;gap:12px}
.ipg__facts dt{color:var(--ipg-muted)}
.ipg__facts dd{font-weight:550;text-align:right}
.ipg__due{display:grid;gap:4px;justify-items:end;align-content:start;padding:16px 18px;border-radius:12px;background:var(--ipg-tint);text-align:right}
.ipg__due .ipg__label{margin:0}
.ipg__due strong{font-size:27px;font-weight:700;letter-spacing:-0.02em;line-height:1.1;color:var(--ipg-ink)}
.ipg__due small{color:var(--ipg-muted);font-size:12px}
.ipg__lines{width:100%;border-collapse:collapse}
.ipg__lines th{padding:0 0 10px;color:var(--ipg-muted);font-size:10.5px;font-weight:650;letter-spacing:0.08em;text-transform:uppercase;text-align:left;border-bottom:1.5px solid var(--ipg-text)}
.ipg__lines td{padding:12px 0;border-bottom:1px solid var(--ipg-hair);vertical-align:top}
.ipg__lines .n{width:1%;padding-left:20px;text-align:right;white-space:nowrap}
.ipg__lines td.d{overflow-wrap:anywhere}
.ipg__lines td.d small{display:block;color:var(--ipg-muted);font-size:12px}
.ipg__lines td.amt{font-weight:600}
.ipg__empty{padding:22px 0;color:var(--ipg-faint);text-align:center;border-bottom:1px solid var(--ipg-hair)}
.ipg__sum{display:grid;grid-template-columns:minmax(0,1fr) 290px;gap:44px;align-items:start}
.ipg__notes{display:grid;gap:18px;align-content:start;min-width:0;overflow-wrap:anywhere}
.ipg__notes p{white-space:pre-line}
.ipg__notes .ipg__muted{color:var(--ipg-muted)}
.ipg__schedule{border-collapse:collapse;font-variant-numeric:tabular-nums}
.ipg__schedule td{padding:2px 0}
.ipg__schedule td.n{padding-left:24px;text-align:right}
.ipg__totals{display:grid;gap:8px}
.ipg__totals div{display:flex;justify-content:space-between;gap:16px}
.ipg__totals dt{color:var(--ipg-muted)}
.ipg__totals dd{text-align:right}
.ipg__totals .ipg__grand{margin-top:6px;padding-top:12px;border-top:1.5px solid var(--ipg-text);font-size:16px;font-weight:700}
.ipg__totals .ipg__grand dt{color:var(--ipg-text)}
.ipg__totals .ipg__grand dd{color:var(--ipg-ink)}
.ipg__foot{margin-top:auto;display:flex;justify-content:space-between;align-items:flex-end;gap:20px;padding-top:18px;border-top:1px solid var(--ipg-hair);color:var(--ipg-muted);font-size:11px}
.ipg__thanks{color:var(--ipg-text);font-size:12.5px;font-weight:600}
.ipg__foot p:last-child{text-align:right}
.ipg__stamp{position:absolute;top:168px;right:58px;padding:5px 16px;border:3px solid currentColor;border-radius:8px;transform:rotate(-11deg);font-size:26px;font-weight:800;letter-spacing:0.14em;text-transform:uppercase;line-height:1.2;pointer-events:none}
.ipg__stamp[data-stamp="paid"]{color:#1a7f37}
.ipg__stamp[data-stamp="void"]{color:#b42318}
.ipg__ghost{color:var(--ipg-faint)}
/* Typing on the page (the board only): fields look like the page until pointed at. */
.ipg__in{width:calc(100% + 14px);min-width:0;margin:-3px -7px;padding:2px 6px;border:1px solid transparent;border-radius:6px;background:transparent;color:inherit;font:inherit;letter-spacing:inherit;text-align:inherit}
.ipg__in:hover{border-color:var(--ipg-line)}
.ipg__in:focus{border-color:var(--ipg-ink);outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--ipg-ink) 16%,transparent)}
.ipg__in[aria-invalid="true"]{border-color:#b42318}
.ipg__in--num{width:96px;margin-right:-7px;text-align:right}
.ipg__in--qty{width:64px}
.ipg__rm{margin-left:6px;padding:0 4px;border:0;background:none;color:var(--ipg-faint);font:inherit;font-size:15px;line-height:1;cursor:pointer;opacity:0}
.ipg__lines tr:hover .ipg__rm,.ipg__rm:focus-visible{opacity:1}
.ipg__add{justify-self:start;margin-top:-18px;padding:6px 12px;border:1px dashed var(--ipg-line);border-radius:8px;background:none;color:var(--ipg-muted);font:inherit;font-size:12.5px;cursor:pointer}
.ipg__add:hover{border-color:var(--ipg-ink);color:var(--ipg-text)}

/* ── Modern: a rule in the brand's colour across the top, the amount due in a soft band ─────────────────────────── */
.ipg[data-style="modern"]::before{content:"";position:absolute;top:0;left:0;right:0;height:6px;background:var(--ipg-accent)}

/* ── Classic: a serif letterhead, centred, with a double rule ─────────────────────────────────────────────────────── */
.ipg[data-style="classic"]{font-family:"Iowan Old Style","Palatino Linotype",Palatino,Georgia,"Times New Roman",serif;font-size:13.5px;gap:28px}
.ipg[data-style="classic"] .ipg__top{flex-direction:column;align-items:center;gap:14px;padding-bottom:22px;border-bottom:3px double var(--ipg-text);text-align:center}
.ipg[data-style="classic"] .ipg__from{max-width:none;justify-items:center}
.ipg[data-style="classic"] .ipg__logo{object-position:center}
.ipg[data-style="classic"] .ipg__biz{font-size:22px;font-weight:600;letter-spacing:0.01em}
.ipg[data-style="classic"] .ipg__title{justify-items:center;text-align:center}
.ipg[data-style="classic"] .ipg__title h1{font-size:15px;font-weight:600;letter-spacing:0.42em;text-transform:uppercase;color:var(--ipg-ink)}
.ipg[data-style="classic"] .ipg__label,.ipg[data-style="classic"] .ipg__lines th{font-size:12px;font-weight:600;letter-spacing:0.06em;text-transform:none;font-variant:small-caps}
.ipg[data-style="classic"] .ipg__due{padding:14px 16px;border:1px solid var(--ipg-text);border-radius:0;background:none}
.ipg[data-style="classic"] .ipg__due strong{font-weight:600}
.ipg[data-style="classic"] .ipg__lines th{border-bottom:1px solid var(--ipg-text)}
.ipg[data-style="classic"] .ipg__totals .ipg__grand{border-top:3px double var(--ipg-text);font-weight:600}
.ipg[data-style="classic"] .ipg__thanks{font-style:italic;font-weight:400;font-size:14px}
.ipg[data-style="classic"] .ipg__foot{border-top:1px solid var(--ipg-text)}

/* ── Bold: the header in the brand's colour, edge to edge, and the total on a block of it ─────────────────────────── */
.ipg[data-style="bold"] .ipg__top{margin:-60px -64px 0;padding:46px 64px 38px;background:var(--ipg-accent);color:var(--ipg-on)}
.ipg[data-style="bold"] .ipg__contact,.ipg[data-style="bold"] .ipg__no{color:var(--ipg-on)}
.ipg[data-style="bold"] .ipg__logo{padding:8px 10px;border-radius:10px;background:#ffffff}
.ipg[data-style="bold"] .ipg__biz{font-size:19px;font-weight:700}
.ipg[data-style="bold"] .ipg__title h1{font-size:48px;font-weight:800;letter-spacing:-0.01em;text-transform:uppercase;color:var(--ipg-on)}
.ipg[data-style="bold"] .ipg__due{border-radius:14px;background:var(--ipg-accent);color:var(--ipg-on)}
.ipg[data-style="bold"] .ipg__due .ipg__label,.ipg[data-style="bold"] .ipg__due strong,.ipg[data-style="bold"] .ipg__due small{color:var(--ipg-on)}
.ipg[data-style="bold"] .ipg__due strong{font-size:30px;font-weight:800}
.ipg[data-style="bold"] .ipg__lines th{color:var(--ipg-text);border-bottom:3px solid var(--ipg-accent)}
.ipg[data-style="bold"] .ipg__totals .ipg__grand{margin-top:8px;padding:12px 14px;border:0;border-radius:10px;background:var(--ipg-accent)}
.ipg[data-style="bold"] .ipg__totals .ipg__grand dt,.ipg[data-style="bold"] .ipg__totals .ipg__grand dd{color:var(--ipg-on)}
.ipg[data-style="bold"] .ipg__in:focus{border-color:var(--ipg-text)}

/* ── Minimal: hairlines, light figures, wide margins, no fills ────────────────────────────────────────────────────── */
.ipg[data-style="minimal"]{gap:40px;padding:72px 76px 48px}
.ipg[data-style="minimal"] .ipg__biz{font-weight:550}
.ipg[data-style="minimal"] .ipg__title h1{font-size:30px;font-weight:300;letter-spacing:0;color:var(--ipg-text)}
.ipg[data-style="minimal"] .ipg__label{color:var(--ipg-faint);font-weight:500;letter-spacing:0.1em}
.ipg[data-style="minimal"] .ipg__due{padding:0;border-radius:0;background:none}
.ipg[data-style="minimal"] .ipg__due strong{font-size:30px;font-weight:300;color:var(--ipg-text)}
.ipg[data-style="minimal"] .ipg__lines th{font-weight:500;color:var(--ipg-faint);border-bottom:1px solid var(--ipg-line)}
.ipg[data-style="minimal"] .ipg__lines td{padding-top:14px;padding-bottom:14px}
.ipg[data-style="minimal"] .ipg__lines td.amt{font-weight:400}
.ipg[data-style="minimal"] .ipg__totals .ipg__grand{border-top:1px solid var(--ipg-line);font-weight:500;font-size:18px}
.ipg[data-style="minimal"] .ipg__totals .ipg__grand dd{color:var(--ipg-text)}
.ipg[data-style="minimal"] .ipg__thanks{font-weight:400}

/* ── Ledger: boxed and compact, rows striped, figures in a fixed width ────────────────────────────────────────────── */
.ipg[data-style="ledger"]{gap:22px;padding:52px 56px 40px;font-size:12px}
.ipg[data-style="ledger"] .ipg__top{padding-bottom:16px;border-bottom:2px solid var(--ipg-text)}
.ipg[data-style="ledger"] .ipg__title h1{font-size:24px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase}
.ipg[data-style="ledger"] .ipg__band{gap:0;border:1px solid var(--ipg-text)}
.ipg[data-style="ledger"] .ipg__band>*{padding:12px 14px}
.ipg[data-style="ledger"] .ipg__band>*+*{border-left:1px solid var(--ipg-text)}
.ipg[data-style="ledger"] .ipg__due{border-radius:0;background:var(--ipg-tint)}
.ipg[data-style="ledger"] .ipg__lines{border:1px solid var(--ipg-text)}
.ipg[data-style="ledger"] .ipg__lines th{padding:8px 10px;background:var(--ipg-text);color:#ffffff;border:0}
.ipg[data-style="ledger"] .ipg__lines td{padding:8px 10px;border-bottom:1px solid var(--ipg-line)}
.ipg[data-style="ledger"] .ipg__lines td+td{border-left:1px solid var(--ipg-line)}
.ipg[data-style="ledger"] .ipg__lines tbody tr:nth-child(even) td{background:var(--ipg-zebra)}
.ipg[data-style="ledger"] .ipg__lines .n,.ipg[data-style="ledger"] .ipg__totals dd,.ipg[data-style="ledger"] .ipg__due strong,.ipg[data-style="ledger"] .ipg__facts dd{font-family:"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;font-size:0.95em}
.ipg[data-style="ledger"] .ipg__due strong{font-size:22px}
.ipg[data-style="ledger"] .ipg__totals{padding:10px 12px;border:1px solid var(--ipg-text)}
.ipg[data-style="ledger"] .ipg__totals .ipg__grand{border-top:2px solid var(--ipg-text)}

@media print{.ipg{min-height:100vh}.ipg__add,.ipg__rm{display:none}}
`;

/** The printed page's own frame: a Letter page, no margins (the page has its own), backgrounds printed. */
export const INVOICE_PRINT_CSS = '@page{size:letter;margin:0}html,body{margin:0;padding:0;background:#ffffff;-webkit-print-color-adjust:exact;print-color-adjust:exact}';
