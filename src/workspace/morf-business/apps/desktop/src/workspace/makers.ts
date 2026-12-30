/**
 * Morf's makers (owner, 2026-11-15: "what i want that for is to build invoices, scheduling, and payroll/money management,
 * and lets actually use our old canvas and turn that into a workspace to build those things plus things like newsletters,
 * announcements, and marketing campaigns").
 *
 * The Dock's panel is "Make": one tile per maker. A tile opens the business's Workspace (Workspace.tsx: the old canvas,
 * one board per business) on the maker's own tab, with its template filled from the owner's real records and brand. The
 * owner edits on the board; Morf drafts and revises when asked. Nothing is ever sent without the owner's press, and a
 * sample business never sends.
 *
 * ── Adding a maker ─────────────────────────────────────────────────────────────────────────────────────────────────────
 * 1. Write it in its own folder (src/workspace/<id>/), as a `Maker` with this file's `id`, and call `registerMaker(maker)`
 *    at the bottom of its module. Registering replaces the stub of the same id.
 * 2. Add one import line for it to src/workspace/all-makers.ts. That is all the Make panel and the Workspace read.
 * A maker with a `Panel` is built; one without is a stub, and its tile says "Coming next" and opens nothing.
 *
 * What a maker owns: its Panel (the controls beside the board), its Document (pinned on the board, optional), and the
 * template its tab starts with (`layout`: board elements and/or a document Morf drafts on the owner's AI plan). What it
 * reads (`reads`) and what it can export or send (`outputs`) are declared, so the panel and the tests can see them. A
 * maker that sends asks the owner first (`confirmSend`), uses the app's existing send paths (Mail, Messages), and refuses
 * for a sample business (`ctx.sample`).
 */
import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import { CalendarDays, LayoutTemplate, Megaphone, Newspaper, Receipt, Target, Wallet } from 'lucide-react';

import type { CanvasBridge } from '../../shared/desktop-canvas';
import type { CanvasKind } from '../../shared/hub-api';
import type { BoardObject } from '../canvas/board-model';
import type { LocalStore } from '../data/local-store';
import type { BusinessBrand } from '../lib/business-brand';

/**
 * The makers, in the panel's order: wave 1 is Invoice, Newsletter, Announcement and Campaign; wave 2 Schedule and Payroll;
 * Landing page (owner, 2026-11-16: a free static landing builder) came after, in wave 1.
 */
import { MAKER_IDS, isMakerId, type MakerId } from '../../shared/maker-ids';
export { MAKER_IDS, isMakerId, type MakerId };

/** What a maker's template is filled from. */
export type MakerRecord =
  | 'customers' // the business's customers (store `clients`, or SkimpCode's own records)
  | 'unbilled' // work done and not billed (src/billing/unbilled.ts)
  | 'invoices' // the invoice ledger (src/invoices/model.ts)
  | 'staff' // who works there (src/staff)
  | 'bookings' // the schedule's bookings and hours (src/business/records.ts)
  | 'money' // sales, expenses and what is owed
  | 'facts' // what the owner told SkimpCode about the business (src/data/business-facts.ts)
  | 'brand' // logo, colours and name (src/lib/business-brand.ts)
  | 'pay-line'; // how customers pay, in the owner's words (src/messages/state.ts)

/** What a finished piece can become. `email` and `text` send: always asked first, never for a sample business. */
export type MakerOutput = 'save' | 'pdf' | 'png' | 'print' | 'email' | 'text';
export const SENDING_OUTPUTS: readonly MakerOutput[] = ['email', 'text'];

/** The business the Workspace is open on, as every maker reads it. */
export interface MakerContext {
  /** `account:<id>` or `demo:<sample>`: the board, the ledger and the folders are all kept under it. */
  readonly scope: string;
  /** A sample business: made-up customers, so nothing is sent. */
  readonly sample: boolean;
  /** The business's records (PGlite), null until they are open. */
  readonly store: LocalStore | null;
  /** The owner's brand showing now, or null (a sample never shows the owner's). */
  readonly brand: BusinessBrand | null;
  /** The business's name as documents print it. */
  readonly businessName: string;
  /** How customers pay, in the owner's own words ("Venmo @casa-tamal"); '' when not given. */
  readonly payLine: string;
  /** The desktop's bridge to Mail and Messages; absent in a preview, where nothing can be sent. */
  readonly canvas?: CanvasBridge;
  /** Morf's line to the owner (the desktop's speech line). */
  say(line: string): void;
  /**
   * Asks Morf to draft a document on the owner's AI plan (the canvas maker: `document`, `page`, `image`…). It lands on
   * this maker's tab as a card the owner opens, revises in words, and exports.
   */
  draft(prompt: string, kind: CanvasKind): void;
}

/** What a maker's tab starts with, the first time it opens. */
export interface MakerTemplate {
  /**
   * Editable board elements (text, notes, shapes; board-model.ts `objectFromDrag` makes one), in board points. The pinned
   * document takes the top left (0, 0, `documentWidth` wide): put elements to its right or under it.
   */
  readonly elements?: readonly BoardObject[];
  /** A document Morf drafts on the owner's AI plan (the canvas maker), which lands on the maker's tab. */
  readonly draft?: { readonly prompt: string; readonly kind: CanvasKind };
}

export interface MakerViewProps {
  readonly ctx: MakerContext;
}

export interface Maker {
  readonly id: MakerId;
  readonly title: string;
  /** One plain line under the tile. */
  readonly blurb: string;
  readonly icon: LucideIcon;
  /** The tile's colour: tokens of the desktop's look (`var(--…)`, or a `color-mix` of them), never a literal colour. */
  readonly tone: string;
  /** Which template it starts from, by name ("invoice/branded"). */
  readonly template: string;
  /** What it reads from the business to fill the template. */
  readonly reads: readonly MakerRecord[];
  /** What it can export or send. */
  readonly outputs: readonly MakerOutput[];
  /** 1 or 2: which wave of the plan it is in. */
  readonly wave: 1 | 2;
  /** The controls beside the board. Absent: a stub, "Coming next". */
  readonly Panel?: ComponentType<MakerViewProps>;
  /** The document pinned on the maker's tab, and how wide it is on the board. */
  readonly Document?: ComponentType<MakerViewProps>;
  readonly documentWidth?: number;
  /** The template's board elements and draft, laid out once, the first time the tab opens. */
  layout?(ctx: MakerContext): MakerTemplate;
}

const stub = (m: Omit<Maker, 'Panel' | 'Document' | 'documentWidth' | 'layout'>): Maker => m;

/** Every maker, as stubs: each maker's own module replaces its stub with `registerMaker`. */
const STUBS: Readonly<Record<MakerId, Maker>> = {
  invoice: stub({ id: 'invoice', title: 'Invoice', blurb: 'Bill a customer, in your brand', icon: Receipt, tone: 'var(--signal-green)', template: 'invoice/branded', reads: ['customers', 'unbilled', 'invoices', 'brand', 'pay-line'], outputs: ['save', 'pdf', 'email', 'text'], wave: 1 }),
  schedule: stub({ id: 'schedule', title: 'Schedule', blurb: "Build the week's shifts", icon: CalendarDays, tone: 'var(--hand-ink-blue)', template: 'schedule/week', reads: ['staff', 'bookings', 'brand'], outputs: ['save', 'pdf', 'png', 'text'], wave: 2 }),
  payroll: stub({ id: 'payroll', title: 'Payroll & money', blurb: "Pay people, see what's in and out", icon: Wallet, tone: 'var(--signal-amber)', template: 'payroll/period', reads: ['staff', 'money', 'invoices'], outputs: ['save', 'pdf'], wave: 2 }),
  newsletter: stub({ id: 'newsletter', title: 'Newsletter', blurb: 'News for your customers', icon: Newspaper, tone: 'var(--accent)', template: 'newsletter/issue', reads: ['facts', 'brand', 'customers'], outputs: ['save', 'pdf', 'email'], wave: 1 }),
  announcement: stub({ id: 'announcement', title: 'Announcement', blurb: 'Hours, news, a change, said once', icon: Megaphone, tone: 'var(--hand-ink-red)', template: 'announcement/card', reads: ['facts', 'brand'], outputs: ['save', 'png', 'pdf', 'email', 'text'], wave: 1 }),
  landing: stub({ id: 'landing', title: 'Landing page', blurb: 'A page for your business, free', icon: LayoutTemplate, tone: 'color-mix(in srgb, var(--signal-green) 55%, var(--hand-ink-blue))', template: 'landing/interview', reads: ['facts', 'brand'], outputs: ['save'], wave: 1 }),
  campaign: stub({ id: 'campaign', title: 'Campaign', blurb: 'An offer, its posts and emails', icon: Target, tone: 'color-mix(in srgb, var(--hand-ink-blue) 60%, var(--hand-ink-red))', template: 'campaign/offer', reads: ['facts', 'brand', 'customers'], outputs: ['save', 'png', 'pdf', 'email'], wave: 1 }),
};

const registry = new Map<MakerId, Maker>(MAKER_IDS.map((id) => [id, STUBS[id]]));

/** Puts a maker in the panel, in place of its stub (or of an earlier registration of the same id). */
export function registerMaker(maker: Maker): void {
  if (!isMakerId(maker.id)) throw new Error(`Unknown maker: ${String(maker.id)}`);
  registry.set(maker.id, maker);
}

/** Every maker, in the panel's order. */
export const makers = (): readonly Maker[] => MAKER_IDS.map((id) => registry.get(id)!);
export const makerOf = (id: MakerId): Maker => registry.get(id)!;
/** Built: it has its controls. A stub's tile says "Coming next". */
export const isBuilt = (maker: Maker): boolean => maker.Panel !== undefined;

/** Tests only: back to the stubs. */
export function resetMakers(): void {
  for (const id of MAKER_IDS) registry.set(id, STUBS[id]);
}
