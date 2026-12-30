/**
 * Morf's own business records: the entities a business keeps in Morf when no other system owns them (schema.ts
 * `SourceOfTruth` kind `morf`). One record set per business, kept apart by business id, so two businesses never share a
 * customer, a booking or an order. Versioned: `migrateRecords` brings an older set up without losing an id. Money is in
 * cents, instants are ISO strings in UTC, civil days are YYYY-MM-DD.
 *
 * Invoices are not here: they stay in the invoice ledger (invoices/model.ts), one ledger per business, linked to the
 * booking, milestone or order they bill by `subject`.
 */

export const RECORDS_VERSION = 1;

export interface Customer { readonly id: string; readonly name: string; readonly email: string | null; readonly phone: string | null; readonly extra: Readonly<Record<string, string | number | boolean>> }
export interface Service { readonly id: string; readonly name: string; readonly minutes: number; /** Cents, or null when not priced. */ readonly price: number | null }
/** Minutes after midnight, local to the business's time zone. */
export type Span = readonly [number, number];
export interface Resource {
  readonly id: string;
  readonly name: string;
  /** The services this person or thing can do. */
  readonly services: readonly string[];
  /** Working hours per weekday (0 Sunday … 6 Saturday). */
  readonly hours: Readonly<Record<number, readonly Span[]>>;
}
export type BookingStatus = 'booked' | 'completed' | 'cancelled' | 'no-show';
export interface Change { readonly at: string; readonly what: string; readonly by: 'hand' | 'morf' }
export interface Booking {
  readonly id: string;
  readonly serviceId: string;
  readonly resourceId: string;
  readonly customerId: string;
  readonly start: string;
  readonly end: string;
  readonly status: BookingStatus;
  /** Cancelled inside the business's cancellation window (only when it has one). */
  readonly late: boolean;
  readonly history: readonly Change[];
}
export type ProjectStatus = 'active' | 'on-hold' | 'completed' | 'cancelled';
/** How the project is billed. Only fixed amounts per milestone are built; the rest are named so a proposal can say so. */
export type Billing = 'milestones';
export interface Project {
  readonly id: string;
  readonly customerId: string;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly start: string | null;
  readonly due: string | null;
  readonly billing: Billing;
  readonly lead: string | null;
}
export type MilestoneStatus = 'planned' | 'in-progress' | 'done';
export interface Milestone {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly due: string | null;
  readonly status: MilestoneStatus;
  /** Cents agreed for it, or null when not agreed yet. */
  readonly amount: number | null;
  readonly assignee: string | null;
  /** The invoice that bills it. Its state is the invoice's own; progress never implies it. */
  readonly invoiceId: string | null;
}
export interface Variant { readonly id: string; readonly name: string; readonly sku: string | null; readonly price: number; readonly onHand: number; readonly reserved: number }
export interface Product { readonly id: string; readonly name: string; readonly variants: readonly Variant[] }
export type Fulfillment = 'unfulfilled' | 'packed' | 'shipped' | 'delivered' | 'cancelled';
export type PaymentState = 'unpaid' | 'paid' | 'refunded';
export interface OrderLine { readonly productId: string; readonly variantId: string; readonly quantity: number; /** Cents each, as priced when ordered. */ readonly price: number }
export interface Order {
  readonly id: string;
  readonly number: string;
  readonly customerId: string;
  readonly lines: readonly OrderLine[];
  readonly fulfillment: Fulfillment;
  readonly payment: PaymentState;
  /** The payment provider's reference, as the owner gave it. Morf records it; it takes no payment itself. */
  readonly paymentRef: string | null;
  readonly placedAt: string;
  readonly history: readonly Change[];
}

export interface BusinessRecords {
  readonly version: number;
  readonly customers: readonly Customer[];
  readonly services: readonly Service[];
  readonly resources: readonly Resource[];
  readonly bookings: readonly Booking[];
  readonly projects: readonly Project[];
  readonly milestones: readonly Milestone[];
  readonly products: readonly Product[];
  readonly orders: readonly Order[];
  /** Labeled sample data, never live: set when the set was filled from a demo. */
  readonly demo: string | null;
}

export const EMPTY_RECORDS: BusinessRecords = { version: RECORDS_VERSION, customers: [], services: [], resources: [], bookings: [], projects: [], milestones: [], products: [], orders: [], demo: null };

export const recordsKey = (businessId: string): string => `morf.business.records.v${RECORDS_VERSION}:${businessId}`;

let counter = 0;
export function newRecordId(prefix: string, now: Date = new Date()): string {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}_${now.getTime().toString(36)}${counter.toString(36)}`;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Older record sets brought up to this version. There is only version 1 so far; an unknown set starts empty. */
export function migrateRecords(raw: unknown): BusinessRecords {
  if (!isRecord(raw)) return EMPTY_RECORDS;
  const version = typeof raw.version === 'number' ? raw.version : RECORDS_VERSION;
  if (version > RECORDS_VERSION) return EMPTY_RECORDS;
  return {
    version: RECORDS_VERSION,
    customers: arr(raw.customers) as Customer[],
    services: arr(raw.services) as Service[],
    resources: arr(raw.resources) as Resource[],
    bookings: arr(raw.bookings) as Booking[],
    projects: arr(raw.projects) as Project[],
    milestones: arr(raw.milestones) as Milestone[],
    products: arr(raw.products) as Product[],
    orders: arr(raw.orders) as Order[],
    demo: typeof raw.demo === 'string' ? raw.demo : null,
  };
}

export function loadRecords(storage: Pick<Storage, 'getItem'> | null, businessId: string): BusinessRecords {
  try { return migrateRecords(JSON.parse(storage?.getItem(recordsKey(businessId)) ?? 'null')); } catch { return EMPTY_RECORDS; }
}

export function saveRecords(storage: Pick<Storage, 'setItem'> | null, businessId: string, records: BusinessRecords): boolean {
  try { storage?.setItem(recordsKey(businessId), JSON.stringify(records)); return true; } catch { return false; }
}

export const findById = <T extends { readonly id: string }>(list: readonly T[], id: string): T | undefined => list.find((x) => x.id === id);
export const replaceById = <T extends { readonly id: string }>(list: readonly T[], next: T): T[] => list.map((x) => (x.id === next.id ? next : x));

/** A name the owner said, matched to one record: exact first, then a word of it. One match only. */
export function findNamed<T extends { readonly id: string; readonly name: string }>(list: readonly T[], said: string): T | null {
  const text = ` ${said.toLowerCase()} `;
  // A name ends at a word edge: "Al" is not in "call alex", "Ann" is not in "annual".
  const exact = list.filter((x) => new RegExp(` ${x.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(text));
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return exact.sort((a, b) => b.name.length - a.name.length)[0]!;
  const hits = list.filter((x) => x.name.toLowerCase().split(/\s+/).filter((w) => w.length >= 4).some((w) => new RegExp(`\\b${w.replace(/[^a-z0-9]/g, '')}\\b`).test(text)));
  return hits.length === 1 ? hits[0]! : null;
}
