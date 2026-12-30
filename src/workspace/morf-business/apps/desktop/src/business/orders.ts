/**
 * Products, stock and orders (owner, 2026-11-11: "Validate quantities and permitted transitions. Respect the system that
 * owns inventory and fulfillment"). Placing an order reserves stock; shipping takes it off the shelf; cancelling before
 * shipping gives it back. Fulfillment and payment are separate states: a paid order is not shipped, a shipped one is not
 * paid. When another system owns stock or fulfillment (schema.ts `sources`), Morf only does what that system's adapter
 * says it accepts, and says so otherwise.
 */
import type { SourceOfTruth } from './schema';
import { findById, newRecordId, replaceById, type BusinessRecords, type Fulfillment, type Order, type OrderLine, type PaymentState, type Product, type Variant } from './records';
import type { Result } from './scheduling';

export const available = (v: Variant): number => Math.max(0, v.onHand - v.reserved);

/** Whether Morf may change stock for products kept where `source` says. */
export function canWriteStock(source: SourceOfTruth | undefined): Result<null> {
  if (!source || source.kind === 'morf' || source.kind === 'demo') return { ok: true, value: null };
  if (source.writes.includes('stock')) return { ok: true, value: null };
  const owner = source.kind === 'connected' ? source.connector : 'the business store';
  return { ok: false, say: `Stock is kept in ${owner}, which doesn't take stock changes from SkimpCode. Change it there.` };
}

const variantOf = (rec: BusinessRecords, productId: string, variantId: string): { product: Product; variant: Variant } | null => {
  const product = findById(rec.products, productId);
  const variant = product?.variants.find((v) => v.id === variantId);
  return product && variant ? { product, variant } : null;
};
const withVariant = (rec: BusinessRecords, productId: string, next: Variant): BusinessRecords => ({
  ...rec,
  products: rec.products.map((p) => (p.id === productId ? { ...p, variants: p.variants.map((v) => (v.id === next.id ? next : v)) } : p)),
});

export function setStock(rec: BusinessRecords, productId: string, variantId: string, onHand: number, source: SourceOfTruth | undefined): Result<BusinessRecords> {
  const allowed = canWriteStock(source);
  if (!allowed.ok) return allowed;
  const found = variantOf(rec, productId, variantId);
  if (!found) return { ok: false, say: 'That product is not on the list.' };
  if (!Number.isInteger(onHand) || onHand < 0) return { ok: false, say: 'Stock is a whole number, zero or more.' };
  if (onHand < found.variant.reserved) return { ok: false, say: `${found.variant.reserved} are held for open orders, so there can't be fewer than that.` };
  return { ok: true, value: withVariant(rec, productId, { ...found.variant, onHand }) };
}

export function placeOrder(rec: BusinessRecords, input: { customerId: string; lines: readonly { productId: string; variantId: string; quantity: number }[] }, source: SourceOfTruth | undefined, by: 'hand' | 'morf', now: Date = new Date()): Result<{ records: BusinessRecords; order: Order }> {
  const allowed = canWriteStock(source);
  if (!allowed.ok) return allowed;
  if (!findById(rec.customers, input.customerId)) return { ok: false, say: 'That customer is not on the list.' };
  if (!input.lines.length) return { ok: false, say: 'The order has nothing in it.' };
  let next = rec;
  const lines: OrderLine[] = [];
  for (const l of input.lines) {
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) return { ok: false, say: 'Quantities are whole numbers above zero.' };
    const found = variantOf(next, l.productId, l.variantId);
    if (!found) return { ok: false, say: 'Something on the order is not on the product list.' };
    if (available(found.variant) < l.quantity) return { ok: false, say: `Only ${available(found.variant)} ${found.product.name}${found.variant.name ? ` (${found.variant.name})` : ''} available.` };
    next = withVariant(next, l.productId, { ...found.variant, reserved: found.variant.reserved + l.quantity });
    lines.push({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, price: found.variant.price });
  }
  const highest = rec.orders.reduce((n, o) => Math.max(n, Number(o.number.replace(/\D/g, '')) || 0), 1000);
  const order: Order = { id: newRecordId('or', now), number: `#${highest + 1}`, customerId: input.customerId, lines, fulfillment: 'unfulfilled', payment: 'unpaid', paymentRef: null, placedAt: now.toISOString(), history: [{ at: now.toISOString(), what: 'placed', by }] };
  return { ok: true, value: { records: { ...next, orders: [...next.orders, order] }, order } };
}

const FULFILL: Readonly<Record<Fulfillment, readonly Fulfillment[]>> = {
  unfulfilled: ['packed', 'cancelled'],
  packed: ['shipped', 'unfulfilled', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};

/** Moves an order's fulfillment one allowed step, keeping stock true: shipping takes it off the shelf, cancelling releases it. */
export function setFulfillment(rec: BusinessRecords, id: string, to: Fulfillment, source: SourceOfTruth | undefined, by: 'hand' | 'morf', now: Date = new Date()): Result<{ records: BusinessRecords; order: Order }> {
  const order = findById(rec.orders, id);
  if (!order) return { ok: false, say: 'That order is not on the list.' };
  if (!FULFILL[order.fulfillment].includes(to)) return { ok: false, say: `An order that is ${order.fulfillment} can't be marked ${to}.` };
  if (to === 'shipped' || to === 'cancelled') { const allowed = canWriteStock(source); if (!allowed.ok) return allowed; }
  let next = rec;
  if (to === 'shipped' || to === 'cancelled') {
    for (const l of order.lines) {
      const found = variantOf(next, l.productId, l.variantId);
      if (!found) continue;
      const reserved = Math.max(0, found.variant.reserved - l.quantity);
      const onHand = to === 'shipped' ? Math.max(0, found.variant.onHand - l.quantity) : found.variant.onHand;
      next = withVariant(next, l.productId, { ...found.variant, reserved, onHand });
    }
  }
  const updated: Order = { ...order, fulfillment: to, history: [...order.history, { at: now.toISOString(), what: to, by }] };
  return { ok: true, value: { records: { ...next, orders: replaceById(next.orders, updated) }, order: updated } };
}

const PAY: Readonly<Record<PaymentState, readonly PaymentState[]>> = { unpaid: ['paid'], paid: ['refunded'], refunded: [] };
/** Records a payment state the provider reported, with its reference. Morf takes and refunds no money itself. */
export function setPayment(rec: BusinessRecords, id: string, to: PaymentState, reference: string | null, by: 'hand' | 'morf', now: Date = new Date()): Result<{ records: BusinessRecords; order: Order }> {
  const order = findById(rec.orders, id);
  if (!order) return { ok: false, say: 'That order is not on the list.' };
  if (!PAY[order.payment].includes(to)) return { ok: false, say: `A ${order.payment} order can't be marked ${to}.` };
  if (to === 'paid' && !reference?.trim()) return { ok: false, say: 'Which payment was it? Give its reference from the payment provider.' };
  const updated: Order = { ...order, payment: to, paymentRef: to === 'paid' ? reference!.trim().slice(0, 80) : order.paymentRef, history: [...order.history, { at: now.toISOString(), what: `payment ${to}`, by }] };
  return { ok: true, value: { records: { ...rec, orders: replaceById(rec.orders, updated) }, order: updated } };
}

export const orderValue = (o: Order): number => o.lines.reduce((s, l) => s + l.quantity * l.price, 0);

/** Variants that need attention: none available, or at or under a low mark. */
export function lowStock(rec: BusinessRecords, low = 3): { product: Product; variant: Variant; available: number }[] {
  return rec.products.flatMap((p) => p.variants.map((v) => ({ product: p, variant: v, available: available(v) }))).filter((x) => x.available <= low).sort((a, b) => a.available - b.available);
}
