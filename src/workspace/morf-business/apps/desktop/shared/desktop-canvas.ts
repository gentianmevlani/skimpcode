/** Morf's desktop: a canvas over every monitor, under the owner's apps. The Morf window opens over it for what the desktop does not do. */
import { parseNotchWorkspaceRequest, type NotchWorkspaceRequest } from './notch-bar.js';
import type { MakeChoice } from './maker-ids.js';
import type { CommsMail, CommsMailResult, MadeDocumentResult } from './comms-mail.js';

export { parseNotchWorkspaceRequest };
export const CANVAS_CHANNELS = {
  /** Renderer to main: true while the pointer is over a widget (window takes the mouse), false to let clicks fall through. */
  interactive: 'canvas:interactive',
  /** Main to renderer only: the owner pressed the show/hide widgets shortcut. */
  widgetsToggle: 'canvas:widgets-toggle',
  /** Main to renderer only: the owner clicked Morf's icon in the Mac's Dock, which opens or closes the app grid. */
  appGrid: 'canvas:app-grid',
  /** Renderer to main: open the Morf window over the desktop, optionally at one place. */
  openWindow: 'canvas:open-window',
  /** Renderer to main: the Morf window is done, back to the desktop (and into Live, if asked). */
  closeWindow: 'canvas:close-window',
  /** Main to renderer only: the open Morf window is asked for a place, or to pick up what the desktop left it. */
  door: 'canvas:door',
  /** Main to renderer only: Live goes on, on the desktop. */
  live: 'canvas:live',
  /** Main to renderer only: a question from the notch that the desktop answers. */
  ask: 'canvas:ask',
  /** Renderer to main: a stage on the canvas (Live, the interview) is talking to the owner, so Right Option is theirs to answer with. */
  talking: 'canvas:talking',
  /**
   * Renderer to main: the owner pressed something that switches desktops ('morf', 'normal' or 'toggle'). Main decides
   * (electron/desk-mode.ts) and tells every window with `deskMode`.
   */
  desk: 'canvas:desk',
  /** Renderer to main, answered: which desktop is showing now. A page asks once when it loads. */
  deskGet: 'canvas:desk-get',
  /** Main to renderer only: a maker (or Text to Paid) picked in the notch's fan menu (owner, 2026-11-18): the desktop opens it. */
  make: 'canvas:make',
  /** Main to renderer only: the desktop switched. */
  deskMode: 'canvas:desk-mode',
  /** Renderer to main, answered: every screen, by name, and which one holds Morf's main desktop. */
  screens: 'canvas:screens',
  /** Renderer to main: put Morf's main desktop on this screen (a display id), kept across launches (2026-11-18). */
  mainScreen: 'canvas:main-screen',
  /** Renderer to main: a button of Morf's window in window mode ('close' | 'minimize' | 'zoom'). Close goes to the owner's desktop. */
  windowControl: 'canvas:window-control',
  /** Renderer to main: the owner's numbers in plain lines, kept in main for a circled question. The overlay never holds them. */
  digest: 'canvas:digest',
  /** Renderer to main: something on the desktop was summoned (the app grid, Live, the interview), so it comes in front of the owner's apps. */
  forward: 'canvas:forward',
  /** Renderer to main, answered: every monitor, so a card dragged past this one's edge knows where it landed. */
  monitors: 'canvas:monitors',
  /** Renderer to main: a question asked on another monitor. The first monitor's desktop answers it. */
  askFirst: 'canvas:ask-first',
  /** Main to the first desktop only: what the owner typed to the floating Morf, for the widget runtime (no Live stage). */
  command: 'canvas:command',
  /**
   * Both ways: a card being dragged, in screen points, or null once it is let go. Main hands it to every other monitor's
   * desktop, which draws the card wherever it reaches onto that monitor, so it never vanishes at an edge.
   */
  carry: 'canvas:carry',
  /** Main to renderer only: a board shortcut from Morf's menu (a page after or before this one, or a new page). */
  board: 'canvas:board',
  /** Main to renderer only: a workspace choice made in the notch's dropdown (shared/notch-bar.ts), run here. */
  workspace: 'canvas:workspace',
  /** Main to renderer only: a chime to play (src/lib/ui-sounds.ts), on the first monitor's desktop, the window always up. */
  chime: 'canvas:chime',
  /**
   * Main to renderer only: where the pointer is on this window ({x, y} in page pixels), polled while Morf's desktop shows.
   * macOS forwards no mouse moves to a click-through window of an app that is not the active one, so the desktop never
   * learned a card was under the pointer and every click fell through to Finder (checked with the real mouse, 2026-11-17).
   */
  pointer: 'canvas:pointer',
  /** Renderer to main, answered: the main card's brief, drawn at once by WholeStack's instant lane (electron/instant-site.ts). */
  instantSite: 'canvas:instant-site',
  /** Renderer to main, answered: a new business's own site, from the onboarding's answers and chosen look (electron/instant-site.ts businessSite). */
  businessSite: 'canvas:business-site',
  /** An invoice sent through the Mac's Mail, as a PDF to the customer's address (electron/invoice-mail.ts). */
  invoiceMail: 'canvas:invoice-mail',
  /** comms makers: one marketing email to one customer through the Mac's Mail, footer added by main (electron/comms-mail.ts). */
  commsMail: 'canvas:comms-mail',
  /** comms makers: the page of a document Morf drafted on the Workspace's board, to read its words into an email. */
  commsDocument: 'canvas:comms-document',
  /** Renderer to main, answered: one photo the owner brought in and a question about it (electron/photo-read.ts). */
  photoRead: 'canvas:photo-read',
  /** Renderer to main, answered: the last month of one-to-one texts from Messages on this Mac (electron/messages-reader.ts). Asked only while the owner has it on. */
  messagesRead: 'canvas:messages-read',
  /** Renderer to main, answered: the last month of calls from the call history on this Mac (electron/calls-reader.ts). Asked only while the owner has Messages on. */
  callsRead: 'canvas:calls-read',
  /** Renderer to main, answered: the last month of mail between the owner and people, from Apple Mail's index on this Mac (electron/mail-reader.ts). Asked only while the owner has Messages on. */
  mailRead: 'canvas:mail-read',
  /** Renderer to main, answered: the last month of one-to-one WhatsApp chats on this Mac (electron/whatsapp-reader.ts). Asked only while the owner has Messages on. */
  whatsAppRead: 'canvas:whatsapp-read',
  /** Renderer to main, answered: one question about the owner's texts for the words model (electron/messages-pick.ts). Asked only while the owner has AI reading on. */
  messagesPick: 'canvas:messages-pick',
  /** Renderer to main, answered: one text the owner pressed Send on, into a conversation Messages already has (electron/messages-send.ts). */
  messagesSend: 'canvas:messages-send',
  /** Renderer to main: open System Settings at Full Disk Access, which reading Messages needs. */
  fullDiskAccess: 'canvas:full-disk-access',
  /** Main to renderer only: a first-run circle with no AI to answer it, in this page's coordinates. The desktop answers it from the facts. */
  firstRunCircle: 'canvas:first-run-circle',
  /** Main to renderer only: a first-run circle was answered for real, on the person's plan. */
  firstRunAsked: 'canvas:first-run-asked',
  /** Main to renderer only: the Morf window closed, so the desktop is in front again. */
  windowClosed: 'canvas:window-closed',
} as const;

export const CANVAS_TOGGLE_SHORTCUT = 'Alt+Shift+W';

/** The places Morf opens: the Dock's doors. */
/** `workspace` is the Agent Workspace (owner, 2026-11-09: its own button beside the Canvas in the top-right menu). */
export const WINDOW_DOORS = ['home', 'live', 'build', 'create', 'canvas', 'settings', 'workspace'] as const;
export type WindowDoor = (typeof WINDOW_DOORS)[number];

const isDoor = (v: unknown): v is WindowDoor => typeof v === 'string' && (WINDOW_DOORS as readonly string[]).includes(v);

/** A door from the renderer, or null for anything else. */
export const parseDoor = (door: unknown): WindowDoor | null => (isDoor(door) ? door : null);

/** The door a window was opened at (its `door` query), if it names one. */
export function doorFromQuery(search: string): WindowDoor | null {
  const door = new URLSearchParams(search).get('door');
  return isDoor(door) ? door : null;
}

/** A monitor's usable area, in screen points. */
export interface MonitorArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A rectangle in a page's own coordinates. */
export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A rect drawn on an overlay over `display` (whose origin is `displayAt`), moved into a canvas page whose content starts at `canvasAt`. */
export function canvasRect(rect: CanvasRect, displayAt: { x: number; y: number }, canvasAt: { x: number; y: number }): CanvasRect {
  return { x: rect.x + displayAt.x - canvasAt.x, y: rect.y + displayAt.y - canvasAt.y, width: rect.width, height: rect.height };
}

/** A card on its way across monitors: which one, and where it is, in screen points. */
export interface CardCarry {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const finite = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/** A carry from another window, or null for anything that is not one. */
export function parseCarry(raw: unknown): CardCarry | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== 'string' || c.id.length === 0 || c.id.length > 200) return null;
  if (!finite(c.x, -100_000, 100_000) || !finite(c.y, -100_000, 100_000) || !finite(c.w, 1, 20_000) || !finite(c.h, 1, 20_000)) return null;
  return { id: c.id, x: c.x, y: c.y, w: c.w, h: c.h };
}

export const BOARD_ACTIONS = ['page-next', 'page-prev', 'page-new'] as const;
export type BoardAction = (typeof BOARD_ACTIONS)[number];
export const parseBoardAction = (v: unknown): BoardAction | null => (typeof v === 'string' && (BOARD_ACTIONS as readonly string[]).includes(v) ? (v as BoardAction) : null);

/** A first look at the business the owner described: the page (an opaque-origin preview URL) and the name it shows. */
export interface InstantSitePreview {
  url: string;
  name: string | null;
  /** A business's site only: what the page says now (its line, hours and what it sells), the owner's or still the trade's sample. */
  facts?: BusinessSiteFacts | null;
  /** True once what it sells is the owner's own list, not the trade's sample. */
  ownFacts?: boolean;
  /** What customers do on the page: book a time, reserve a table, order, buy, or ask for a quote. */
  siteKind?: 'booking' | 'restaurant' | 'order' | 'shop' | 'quote' | null;
}

/** One thing the business sells. `note` is the line under it, `group` the heading it sits under, `minutes` a booked service's length. */
export interface BusinessSiteOffering {
  name: string;
  price: number;
  note?: string;
  group?: string;
  minutes?: number;
}

/** What only the owner knows (their own details for the page); each replaces the trade's sample once given. */
export interface BusinessSiteFacts {
  tagline?: string;
  hours?: string;
  offerings?: BusinessSiteOffering[];
  /** Who customers can book with, by name (a booking page only). None named, none shown. */
  staff?: string[];
}
export const MAX_SITE_OFFERINGS = 40;
export const MAX_SITE_STAFF = 12;

/** The looks a new business picks between (src/onboarding/new-business.ts names them; electron/instant-site.ts draws them). */
export const BUSINESS_SITE_LOOKS = ['classic', 'clean', 'bold'] as const;
export type BusinessSiteLook = (typeof BUSINESS_SITE_LOOKS)[number];

/** What the owner may change about the page after it is made. Each is optional: without it, the look decides. */
export const BUSINESS_SITE_LAYOUTS = ['split', 'immersive', 'editorial', 'poster'] as const;
export type BusinessSiteLayout = (typeof BUSINESS_SITE_LAYOUTS)[number];
export const BUSINESS_SITE_FONTS = ['modern', 'classic', 'friendly'] as const;
export type BusinessSiteFont = (typeof BUSINESS_SITE_FONTS)[number];
export const BUSINESS_SITE_COLORS = ['blue', 'green', 'red', 'orange', 'purple', 'gold'] as const;
export type BusinessSiteColor = (typeof BUSINESS_SITE_COLORS)[number];
export const BUSINESS_SITE_CORNERS = ['square', 'soft', 'round'] as const;
export type BusinessSiteCorners = (typeof BUSINESS_SITE_CORNERS)[number];

export interface BusinessSiteEdits {
  layout?: BusinessSiteLayout;
  font?: BusinessSiteFont;
  color?: BusinessSiteColor;
  corners?: BusinessSiteCorners;
}

/** What a new business told the onboarding: enough for WholeStack's instant lane to draw its software. */
export interface BusinessSiteRequest extends BusinessSiteEdits {
  name: string;
  /** What it does, in the owner's words. */
  about: string;
  city?: string;
  look: BusinessSiteLook;
  facts?: BusinessSiteFacts;
}

/** A screen, as the switch menu lists it. */
export interface CanvasScreen { readonly id: number; readonly label: string; readonly width: number; readonly height: number; readonly main: boolean }

export type WindowControl = 'close' | 'minimize' | 'zoom';
export const isWindowControl = (v: unknown): v is WindowControl => v === 'close' || v === 'minimize' || v === 'zoom';
/** `window`: Morf's desktop as an ordinary window (electron/desk-mode.ts). */
export type DeskMode = 'normal' | 'morf' | 'window';
export const parseDeskMode = (v: unknown): DeskMode | null => (v === 'normal' || v === 'morf' || v === 'window' ? v : null);

export interface CanvasBridge {
  interactive(on: boolean): void;
  /**
   * Which desktop is showing, from main's one controller (electron/desk-mode.ts): the page follows it and never decides it.
   * Absent (a test double, the browser preview), the board shows as its saved layout says.
   */
  deskMode?(): Promise<DeskMode>;
  onDeskMode?(listener: (mode: DeskMode) => void): () => void;
  /** The owner pressed something that switches desktops. Never called from a timer or a late answer. */
  requestDesk?(to: DeskMode | 'toggle'): void;
  /** A maker or Text to Paid picked in the notch's fan menu: the page opens it. */
  onMake?(listener: (choice: MakeChoice) => void): () => void;
  /** The screens, for choosing where Morf's main desktop is (owner, 2026-11-18). */
  screens?(): Promise<readonly CanvasScreen[]>;
  /** Put Morf's main desktop on another screen. */
  setMainScreen?(id: number): void;
  /** Window mode's own title bar: close (to the owner's desktop), minimize, or zoom. */
  windowControl?(action: WindowControl): void;
  onWidgetsToggle(listener: () => void): () => void;
  /** Optional, so an older preload (or a test double) without it still runs the canvas. */
  onAppGrid?(listener: () => void): () => void;
  /** Opens the Morf window over the desktop (at `door` when given). */
  openWindow?(door?: WindowDoor): void;
  /** Closes the Morf window, back to the desktop, and starts Live there if asked. */
  closeWindow?(thenLive?: boolean): void;
  /** In the open Morf window: the desktop asked for a place, or left something to pick up. */
  onDoor?(listener: (door: WindowDoor | null) => void): () => void;
  /** On the first desktop: a command typed to the floating Morf. A widget takes it, or else Live answers it. */
  onCommand?(listener: (text: string) => void): () => void;
  /** On the desktop: the window asked for Live. */
  onLive?(listener: () => void): () => void;
  /** True while Live or the interview is up: Right Option talks. False hands it back to the circle. */
  talking?(on: boolean): void;
  /** A question from the notch: Live goes on and Morf turns into the answer. */
  onAsk?(listener: (text: string) => void): () => void;
  /** The owner's numbers as they stand, for answering a circled question. */
  digest?(text: string): void;
  /** True while something summoned on the desktop must show over the owner's apps. */
  forward?(on: boolean): void;
  monitors?(): Promise<readonly MonitorArea[]>;
  /** Asks the first monitor's desktop, from another one. */
  askFirst?(text: string): void;
  /** A card being dragged on this monitor, or null once it is let go. */
  carry?(card: CardCarry | null): void;
  /** A card being dragged on another monitor, or null once it was let go there. */
  onCarry?(listener: (card: CardCarry | null) => void): () => void;
  /** A board shortcut from Morf's menu. */
  onBoard?(listener: (action: BoardAction) => void): () => void;
  /** A workspace choice made in the notch. */
  onWorkspace?(listener: (request: NotchWorkspaceRequest) => void): () => void;
  /** The main card's brief, drawn at once as the business's first page; null when there was nothing to draw. */
  instantSite?(brief: string): Promise<InstantSitePreview | null>;
  /** A new business's software, drawn at once in the look it chose. Null when the answers say nothing to draw. */
  businessSite?(request: BusinessSiteRequest): Promise<InstantSitePreview | null>;
  /** Sends an invoice through the Mac's Mail; ok only once Mail said it sent it. */
  sendInvoiceMail?(mail: InvoiceMail): Promise<InvoiceMailResult>;
  /** comms makers: one marketing email to one customer through Mail, only on the owner's press; ok only once Mail sent it. */
  sendCommsMail?(mail: CommsMail): Promise<CommsMailResult>;
  /** comms makers: a finished document Morf drafted on the board, as its page. */
  readMadeDocument?(id: string): Promise<MadeDocumentResult>;
  /** Asks the look model about one photo the owner brought in; the words come back as a proposal, never a record. */
  readPhoto?(photo: PhotoRead): Promise<PhotoReadResult>;
  /** Reads recent one-to-one texts from Messages on this Mac. The rows stay on this Mac unless the owner turned on AI reading (`pickMessages`). */
  readMessages?(): Promise<MessagesReadResult>;
  /** Reads recent calls from the call history on this Mac. They stay on this Mac. */
  readCalls?(): Promise<CallsReadResult>;
  /** Reads recent mail between the owner and people from Apple Mail on this Mac, as text-like rows. They stay on this Mac unless the owner turned on AI reading. */
  readMail?(): Promise<MessagesReadResult>;
  /** Reads recent one-to-one WhatsApp chats on this Mac, as text-like rows. */
  readWhatsApp?(): Promise<MessagesReadResult>;
  /** Asks the words model one question about the owner's texts. The desktop calls it only while the owner has AI reading on; the words come back as a proposal that code checks, never a record. */
  pickMessages?(ask: string): Promise<MessagesPickResult>;
  /** Sends one text through Messages from the owner's own number. Called only from the owner's tap, with the words they saw; ok only once Messages took it. */
  sendMessage?(send: MessagesSend): Promise<MessagesSendResult>;
  /** Opens System Settings at Full Disk Access. */
  openFullDiskAccess?(): void;
  /** A chime main asked for, by name (the renderer plays only names it knows). */
  onChime?(listener: (chime: string) => void): () => void;
  /** Where the pointer is on this window, from main's poll (CANVAS_CHANNELS.pointer). */
  onPointer?(listener: (at: { x: number; y: number }) => void): () => void;
  /** The first run's circle with no AI behind it: where it was drawn, on this page. */
  onFirstRunCircle?(listener: (rect: CanvasRect) => void): () => void;
  /** The first run's circle was answered on the person's plan. */
  onFirstRunAsked?(listener: () => void): () => void;
  /** The Morf window closed: the desktop is in front again. */
  onWindowClosed?(listener: () => void): () => void;
}

declare global {
  interface Window { morfCanvas?: CanvasBridge }
}

export const PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** About 2.2 MB of picture: the desktop sends a photo scaled down to 1600 px (src/photo/reader.ts). */
export const PHOTO_MAX_BASE64 = 3_000_000;
export const PHOTO_ASK_MAX = 6_000;
/** One question about texts: a few conversations at a time (src/messages/picks.ts `batchesOf`). */
export const MESSAGES_ASK_MAX = 24_000;
/** The most of one text Morf sends for the owner. */
export const MESSAGES_SEND_MAX = 1_000;

/** A photo the owner brought in (scaled down by the desktop) and what Morf is asked about it. */
export interface PhotoRead {
  readonly mime: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly base64: string;
  readonly ask: string;
}

/** One text, as src/messages reads it (its `Row`). */
export interface MessagesRow { readonly id: number; readonly chat: string; readonly handle: string; readonly fromMe: boolean; readonly at: number; readonly text: string; readonly guid?: string }

/** One call, as src/messages/calls.ts reads it (its `Call`). */
export interface CallsRow { readonly id: number; readonly handle: string; readonly at: number; readonly outgoing: boolean; readonly answered: boolean; readonly seconds: number; readonly voicemail: boolean }

export type CallsReadResult = { readonly ok: true; readonly calls: CallsRow[] } | { readonly ok: false; readonly reason: 'no-access' | 'error' };

export type MessagesReadResult = { readonly ok: true; readonly rows: MessagesRow[]; readonly calls?: CallsRow[] } | { readonly ok: false; readonly reason: 'no-access' | 'error' };

export type PhotoReadResult = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string };

export type MessagesPickResult = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string };

/** A text to send: Messages' own id for a one-to-one conversation (chat.db `chat.guid`), and the words. */
export interface MessagesSend { readonly chat: string; readonly text: string }

/** `no-access`: the owner has not let Morf control Messages. `no-chat`: Messages has no such conversation (or WhatsApp would not open). `opened`: WhatsApp was opened with the words ready, and the owner sends them there. */
export type MessagesSendResult = { readonly ok: true; readonly opened?: true } | { readonly ok: false; readonly reason: 'no-access' | 'no-chat' | 'error' };

/** An invoice to send: who to, the email's words, and the invoice itself as a printable page. */
export interface InvoiceMail {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  /** The invoice as a standalone HTML page; main prints it to the PDF that is attached. */
  readonly html: string;
  /** The PDF's name, like "INV-0001.pdf". */
  readonly fileName: string;
}

export type InvoiceMailResult =
  | { readonly ok: true; readonly sentAt: string }
  | { readonly ok: false; readonly reason: 'invalid' | 'permission' | 'no-account' | 'failed' | 'unsupported'; readonly message: string };
