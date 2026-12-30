/**
 * The business's own folders (owner, 2026-11-12: "lets add those folders we were using for our desktop files earlier to
 * actually be folders inside morfs desktop widgets for invoices, scheduling, or any other files you would want to save
 * from the past inside them just for your business").
 *
 * Real folders on this Mac, kept by Morf apart from the owner's Desktop: one set per business (a sample business never
 * shares the owner's), each a folder Finder can open. Files go in by being dropped on a folder (a copy; the original
 * stays where it was) and Morf files the invoices it sends into Invoices. Read and written in main; the page only shows
 * them and asks.
 */
export const BUSINESS_FILE_CHANNELS = {
  list: 'business-files:list',
  add: 'business-files:add',
  save: 'business-files:save',
  /** A page Morf laid out (an invoice from the Workspace), printed to a PDF in one of the folders. */
  savePdf: 'business-files:save-pdf',
  open: 'business-files:open',
  reveal: 'business-files:reveal',
  drag: 'business-files:drag',
  /** A folder of the owner's own (owner, 2026-11-18: "they can also create their own folders too"). */
  create: 'business-files:create',
  /** Main to renderer only: something in a business's folders changed. */
  changed: 'business-files:changed',
} as const;

/**
 * The folders every business has (owner, 2026-11-18: "we should have an invoices, customers, spreadsheets, whatever is
 * universal for most businesses"). Invoices and Schedules keep their ids: Morf files sent invoices and posted schedules there.
 */
export const BUSINESS_FOLDERS = [
  { id: 'invoices', name: 'Invoices' },
  { id: 'customers', name: 'Customers' },
  { id: 'spreadsheets', name: 'Spreadsheets' },
  { id: 'receipts', name: 'Receipts' },
  { id: 'contracts', name: 'Contracts' },
  { id: 'schedules', name: 'Schedules' },
  { id: 'documents', name: 'Documents' },
] as const;
export type BuiltInFolderId = (typeof BUSINESS_FOLDERS)[number]['id'];
/** A built-in folder, or one the owner made (`own:<its name>`). */
export type BusinessFolderId = BuiltInFolderId | `own:${string}`;
export const BUSINESS_FOLDER_IDS = BUSINESS_FOLDERS.map((f) => f.id) as readonly BuiltInFolderId[];

/** A folder name the owner may give: what Finder accepts, not hidden, not one of the built-ins (any case). */
export const MAX_FOLDER_NAME = 60;
export function ownFolderName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/[/:\\\u0000-\u001f]/g, '').replace(/^\.+/, '').replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER_NAME).trim();
  if (!name || BUSINESS_FOLDERS.some((f) => f.name.toLowerCase() === name.toLowerCase())) return null;
  return name;
}
export const ownFolderId = (name: string): BusinessFolderId => `own:${name}`;
export const isBusinessFolderId = (v: unknown): v is BusinessFolderId =>
  typeof v === 'string' && ((BUSINESS_FOLDER_IDS as readonly string[]).includes(v) || (v.startsWith('own:') && ownFolderName(v.slice(4)) === v.slice(4)));

/** Whose folders: the ledger's scope (`account:<id>` or `demo:<sample>`). Anything else is refused. */
export const BUSINESS_SCOPE = /^(account|demo):[A-Za-z0-9._-]{1,120}$/;
export const isBusinessScope = (v: unknown): v is string => typeof v === 'string' && BUSINESS_SCOPE.test(v);

export interface BusinessFile {
  readonly name: string;
  readonly path: string;
  /** Bytes. */
  readonly size: number;
  /** Last changed, ms since the epoch. */
  readonly modified: number;
  /** Finder's icon as a data URL; null when macOS gave none. */
  readonly icon: string | null;
}

export interface BusinessFolder {
  readonly id: BusinessFolderId;
  readonly name: string;
  readonly path: string;
  /** Newest first. */
  readonly files: readonly BusinessFile[];
}

export type BusinessFolderList = { readonly ok: true; readonly folders: readonly BusinessFolder[] } | { readonly ok: false; readonly reason: 'unavailable' };

/** What a drop did: how many files were copied in, and how many were not (folders, unreadable, links). */
export interface AddResult { readonly added: number; readonly skipped: number }

export interface BusinessFilesBridge {
  list(scope: string): Promise<BusinessFolderList>;
  /** Copies dropped files into one of the folders. Takes the drop's File objects; their paths are read in the preload. */
  add(scope: string, folder: BusinessFolderId, files: readonly File[]): Promise<AddResult>;
  /** Writes a file Morf made (an invoice it sent) into a folder. Text only. Resolves to the saved file's name, or null. */
  save(scope: string, folder: BusinessFolderId, fileName: string, text: string): Promise<string | null>;
  /**
   * Prints a page Morf laid out (a standalone HTML document, no script) to a PDF in a folder, as an invoice is printed for
   * Mail. Resolves to the saved file's name (a free one when the name is taken), or null.
   */
  savePdf?(scope: string, folder: BusinessFolderId, fileName: string, html: string): Promise<string | null>;
  /** Opens a file in its app, as a double click in Finder would. Only a file inside this business's folders. */
  open(scope: string, path: string): Promise<void>;
  /** Shows a folder in Finder. */
  reveal(scope: string, folder: BusinessFolderId): Promise<void>;
  /** Makes a folder of the owner's own; resolves to its id (an existing one of that name too), or null when the name is refused. */
  create?(scope: string, name: string): Promise<BusinessFolderId | null>;
  /** A real file drag of a file out of a folder (to Mail, Finder, the Trash). */
  drag(scope: string, path: string): Promise<void>;
  onChanged(listener: () => void): () => void;
}

declare global {
  interface Window { morfBusinessFiles?: BusinessFilesBridge }
}
