/**
 * The fields the owner types into on an invoice, and the small helpers the sheet and the page both draw with. Its own
 * file, with nothing heavy in it, so the printed page (InvoicePage.tsx, used by mail.ts) never pulls in the desktop.
 */
import { useState, type ReactElement } from 'react';
import { spokenDecimal, useMakerVoiceField } from '../workspace/maker-voice-target';

export const qty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, ''));
export const per = (unit: string | null) => (unit === 'hour' ? '/hr' : unit === 'day' ? '/day' : unit === 'sq ft' ? '/sq ft' : unit === 'item' ? ' each' : '');

/**
 * The owner's own hands on the invoice: each goes through the same change Morf's words do (widget-runtime/invoices).
 * A change answers whether it was kept; false leaves what was typed in its field.
 */
export type Kept = Promise<boolean> | boolean | void;
export interface InvoiceEdits {
  billTo(name: string): Kept;
  line(lineId: string, patch: { description?: string; quantity?: number; rate?: number; discountPercent?: number }): Kept;
  removeLine(lineId: string): Kept;
  addLine(): Kept;
}

export const toNumber = (v: string): number => { const n = Number(v.replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? n : 0; };
/** A number being typed: "12", "12.", "1,200.5", ".5". Anything else waits for more typing before it is kept. */
const NUMBER_TYPED = /^\s*(?:\d[\d,]*(?:\.\d*)?|\.\d+)\s*$/;

/**
 * A field the owner types into. What they typed stays shown while they type ("12." is not snapped back to "12") and
 * after a change that could not be kept, so a failed save never loses their work; otherwise it shows the record.
 */
export function Field({ value, label, numeric, className, keep }: { value: string; label: string; numeric?: boolean; className: string; keep: (typed: string) => Kept }): ReactElement {
  const [typed, setTyped] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const change = (text: string) => {
    setTyped(text);
    if (numeric && !NUMBER_TYPED.test(text)) return;
    void Promise.resolve(keep(text)).then((ok) => setFailed(ok === false), () => setFailed(true));
  };
  const voiceField = useMakerVoiceField(label, value, async (words) => {
    const text = numeric ? spokenDecimal(words) : words;
    if (text === null || text.length > 400 || (numeric && Number(text) > 1_000_000)) return false;
    const ok = await keep(text);
    if (ok !== false) { setTyped(null); setFailed(false); }
    return ok;
  }, typed !== null && typed !== value);
  return (
    <input
      {...voiceField}
      className={className}
      aria-label={label}
      aria-invalid={failed || undefined}
      inputMode={numeric ? 'decimal' : undefined}
      value={typed ?? value}
      onChange={(e) => change(e.target.value)}
      onBlur={() => { if (!failed) setTyped(null); }}
    />
  );
}

