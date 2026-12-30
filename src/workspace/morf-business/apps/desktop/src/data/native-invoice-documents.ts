import { formatUsdCents } from './money-format';
import { INVOICE_DOCUMENT_MAX_BYTES, INVOICE_PAYLOAD_MAX_BYTES, type InvoiceStoredDocument, type InvoiceVersionPayload } from './native-invoice-contract';

const encoder = new TextEncoder();
const HASH = /^[a-f0-9]{64}$/;
const canonicalValue = (value: unknown): unknown => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonicalValue(item)]));
  }
  throw new Error('Invoice snapshots contain an unsupported value.');
};
export const canonicalInvoiceJson = (value: unknown): string => JSON.stringify(canonicalValue(value));
export async function invoiceHash(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', Uint8Array.from(bytes));
  return [...new Uint8Array(digest)].map((part) => part.toString(16).padStart(2, '0')).join('');
}
const base64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
};
export function invoiceDocumentBytes(stored: Pick<InvoiceStoredDocument, 'bytesBase64'>): Uint8Array {
  if (typeof stored.bytesBase64 !== 'string' || stored.bytesBase64.length > Math.ceil(INVOICE_DOCUMENT_MAX_BYTES / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(stored.bytesBase64)) throw new Error('The saved invoice document bytes are invalid.');
  const binary = atob(stored.bytesBase64);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (!bytes.length || bytes.length > INVOICE_DOCUMENT_MAX_BYTES || base64(bytes) !== stored.bytesBase64) throw new Error('The saved invoice document bytes are invalid.');
  return bytes;
}
const escape = (value: string): string => {
  if (typeof value !== 'string') throw new Error('The invoice contains an invalid text snapshot.');
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
};
const money = (value: number) => escape(formatUsdCents(value));
const party = (name: string, lines: string[], email: string, reference: string) => `<strong>${escape(name)}</strong>${[...lines, email, reference].filter(Boolean).map((line) => `<div>${escape(line)}</div>`).join('')}`;

/** Render once from a frozen payload. After the first release, template changes require a new renderer version. */
export async function buildInvoiceDocument(payload: InvoiceVersionPayload): Promise<InvoiceStoredDocument> {
  if (payload.rendererVersion !== 1) throw new Error('The invoice renderer version is unsupported.');
  const payloadJson = canonicalInvoiceJson(payload);
  if (encoder.encode(payloadJson).length > INVOICE_PAYLOAD_MAX_BYTES) throw new Error('The invoice snapshot is too large.');
  const payloadHash = await invoiceHash(payloadJson);
  const title = payload.kind === 'credit_note' ? 'Credit note' : payload.kind === 'debit_note' ? 'Debit note' : 'Invoice';
  const rows = [
    ...payload.items.map((item) => ({ description: item.description, net: item.netCents, tax: item.taxCents, gross: item.grossCents, taxReference: item.taxReference })),
    ...payload.credits.map((item) => ({ description: item.description, net: item.netCents, tax: item.taxCents, gross: item.grossCents, taxReference: item.taxReference })),
    ...payload.debits.map((item) => ({ description: item.description, net: item.netCents, tax: item.taxCents, gross: item.grossCents, taxReference: item.taxReference })),
  ];
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="invoice-payload-sha256" content="${payloadHash}"><title>${title} ${escape(payload.number)}</title><style>body{font:15px/1.5 system-ui,sans-serif;color:#161616;background:#fff;max-width:920px;margin:40px auto;padding:0 24px}h1{font-size:30px;margin-bottom:0}section{margin:24px 0}.parties{display:grid;grid-template-columns:1fr 1fr;gap:24px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ccc;padding:10px 8px;text-align:left;vertical-align:top}.money{text-align:right;white-space:nowrap}.reference{font-size:11px;color:#555;overflow-wrap:anywhere}.totals{margin-left:auto;max-width:380px}.totals div{display:flex;justify-content:space-between;gap:24px}.note{white-space:pre-wrap}@media print{body{margin:0;max-width:none}}</style></head><body><h1>${title} ${escape(payload.number)}</h1><div>Version ${payload.revision} · ${escape(payload.currency)}</div><section class="parties"><div>${party(payload.seller.name, payload.seller.addressLines, payload.seller.email, payload.seller.reference)}</div><div>Bill to<br>${party(payload.customer.name, payload.customer.addressLines, payload.customer.email, payload.customer.reference)}</div></section><section>Issue date: ${escape(payload.issuedOn)}<br>Due date: ${escape(payload.dueOn)}<div class="note">${escape(payload.terms)}</div></section><table><thead><tr><th>Description</th><th class="money">Net</th><th class="money">Tax</th><th class="money">Gross</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${escape(row.description)}<div class="reference">Owner-declared tax treatment: ${escape(row.taxReference)}</div></td><td class="money">${money(row.net)}</td><td class="money">${money(row.tax)}</td><td class="money">${money(row.gross)}</td></tr>`).join('')}</tbody></table><section class="totals"><div><span>Net</span><span>${money(payload.netCents)}</span></div><div><span>Owner-declared tax</span><span>${money(payload.taxCents)}</span></div><div><strong>Gross</strong><strong>${money(payload.grossCents)}</strong></div>${payload.kind === 'invoice' ? `<div><span>Recorded deposit applied</span><span>${money(payload.depositAppliedCents)}</span></div><div><strong>Amount after listed deposits</strong><strong>${money(payload.balanceAtIssueCents)}</strong></div>` : ''}</section>${payload.deposits.length ? `<section><strong>Original deposit references</strong>${payload.deposits.map((deposit) => `<div class="reference">${escape(deposit.receiptLabel)} · ${money(deposit.amountCents)}</div>`).join('')}</section>` : ''}<section class="note">${escape(payload.note)}</section><footer class="reference">This document preserves the reviewed amounts and recorded deposit references. Other payments and returns are recorded separately.</footer></body></html>`;
  const bytes = encoder.encode(html);
  if (bytes.length > INVOICE_DOCUMENT_MAX_BYTES) throw new Error('The invoice document is too large.');
  return { mediaType: 'text/html; charset=utf-8', bytesBase64: base64(bytes), byteLength: bytes.length, sha256: await invoiceHash(bytes), payloadJson, payloadHash };
}

/** Refuse corrupted or inconsistent snapshots. Never regenerate a replacement for missing bytes. */
export async function verifyInvoiceDocument(stored: InvoiceStoredDocument): Promise<InvoiceVersionPayload> {
  if (stored.mediaType !== 'text/html; charset=utf-8' || !HASH.test(stored.sha256) || !HASH.test(stored.payloadHash) || typeof stored.payloadJson !== 'string' || encoder.encode(stored.payloadJson).length > INVOICE_PAYLOAD_MAX_BYTES) throw new Error('The saved invoice document metadata is invalid.');
  const bytes = invoiceDocumentBytes(stored);
  if (stored.byteLength !== bytes.length || await invoiceHash(bytes) !== stored.sha256 || await invoiceHash(stored.payloadJson) !== stored.payloadHash) throw new Error('The saved invoice document hash does not match its original bytes.');
  const payload: unknown = JSON.parse(stored.payloadJson);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !('schemaVersion' in payload) || payload.schemaVersion !== 1) throw new Error('The saved invoice payload version is unsupported.');
  const rebuilt = await buildInvoiceDocument(payload as InvoiceVersionPayload);
  if (rebuilt.payloadJson !== stored.payloadJson || rebuilt.sha256 !== stored.sha256 || rebuilt.bytesBase64 !== stored.bytesBase64) throw new Error('The saved invoice document does not match its frozen payload.');
  return payload as InvoiceVersionPayload;
}
