/**
 * Persisted user-curated Library for Agent Workspace › Library.
 * Starts completely empty; items appear here only when the user clicks "Add to Library" in Home › Tools.
 */
import { useCallback, useEffect, useState } from 'react';
import type { WorkspaceStarter } from '../../../../shared/workspace-starters';
import { readDraft } from '../composer-helpers';
import { islxDesktop } from '../desktop';
import { errText, type V4Ctx } from '../model';
import { giveToSkim } from '../starters';
import type { Piece } from './tools-data';

const STORAGE_KEY = 'skimpcode.user-library.v1';
const EVENT_NAME = 'skimpcode-user-library';
export const HOME_VIEW_KEY = 'islx.v4.home.view';
export const HOME_VIEW_EVENT = 'skimpcode-home-view';

export type LibraryPageKind = 'index' | 'dashboard';

export type UserLibraryApp = {
  readonly key: string;
  readonly type: 'app';
  readonly slug: string;
  readonly starterKind: 'app' | 'shop';
  readonly name: string;
  readonly tagline: string;
  readonly category: string;
  readonly source: boolean;
  readonly pictured?: boolean;
  readonly pages?: readonly string[];
  readonly addedAt: number;
};

export type UserLibraryTemplate = {
  readonly key: string;
  readonly type: 'template';
  readonly slug: string;
  readonly pageKind: LibraryPageKind;
  readonly file: LibraryPageKind;
  readonly name: string;
  readonly tagline: string;
  readonly category: string;
  readonly pages?: readonly string[];
  readonly addedAt: number;
};

export type UserLibraryComponent = {
  readonly key: string;
  readonly type: 'component';
  readonly componentId: string;
  readonly name: string;
  readonly kind: string;
  readonly addedAt: number;
};

export type UserLibraryItem = UserLibraryApp | UserLibraryTemplate | UserLibraryComponent;
export type NewUserLibraryItem =
  | Omit<UserLibraryApp, 'addedAt'>
  | Omit<UserLibraryTemplate, 'addedAt'>
  | Omit<UserLibraryComponent, 'addedAt'>;

export const appLibraryKey = (kind: 'app' | 'shop', slug: string): string => `app:${kind}:${slug}`;
export const templateLibraryKey = (pageKind: LibraryPageKind, slug: string): string => `template:${pageKind}:${slug}`;
export const componentLibraryKey = (componentId: string): string => `component:${componentId}`;

export function starterToAppLibraryItem(starter: WorkspaceStarter): Omit<UserLibraryApp, 'addedAt'> {
  const starterKind: 'app' | 'shop' = starter.kind === 'shop' ? 'shop' : 'app';
  return {
    key: appLibraryKey(starterKind, starter.slug),
    type: 'app',
    slug: starter.slug,
    starterKind,
    name: starter.name,
    tagline: starter.tagline,
    category: starter.category,
    source: starter.source,
    pictured: starter.pictured,
    pages: starter.pages,
  };
}

export function starterToTemplateLibraryItem(
  starter: WorkspaceStarter,
  pageKind: LibraryPageKind,
  file: LibraryPageKind,
): Omit<UserLibraryTemplate, 'addedAt'> {
  return {
    key: templateLibraryKey(pageKind, starter.slug),
    type: 'template',
    slug: starter.slug,
    pageKind,
    file,
    name: starter.name,
    tagline: starter.tagline,
    category: starter.category,
    pages: starter.pages,
  };
}

export function pieceToComponentLibraryItem(piece: Piece): Omit<UserLibraryComponent, 'addedAt'> {
  return {
    key: componentLibraryKey(piece.id),
    type: 'component',
    componentId: piece.id,
    name: piece.name,
    kind: piece.kind,
  };
}

function isValidItem(value: unknown): value is UserLibraryItem {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (typeof v.key !== 'string' || !v.key || typeof v.name !== 'string' || typeof v.addedAt !== 'number') return false;
  if (v.type === 'app') return typeof v.slug === 'string' && (v.starterKind === 'app' || v.starterKind === 'shop');
  if (v.type === 'template') return typeof v.slug === 'string' && (v.pageKind === 'index' || v.pageKind === 'dashboard') && (v.file === 'index' || v.file === 'dashboard');
  if (v.type === 'component') return typeof v.componentId === 'string' && typeof v.kind === 'string';
  return false;
}

export function readUserLibrary(): readonly UserLibraryItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isValidItem) : [];
  } catch {
    return [];
  }
}

function writeUserLibrary(items: readonly UserLibraryItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    /* Storage full or blocked; keep in-memory state via event. */
  }
  window.dispatchEvent(new Event(EVENT_NAME));
}

export function addToUserLibrary(item: NewUserLibraryItem): boolean {
  const current = readUserLibrary();
  if (current.some((existing) => existing.key === item.key)) return false;
  const entry = { ...item, addedAt: Date.now() } as UserLibraryItem;
  writeUserLibrary([...current, entry]);
  return true;
}

export function removeFromUserLibrary(key: string): void {
  const current = readUserLibrary();
  const next = current.filter((item) => item.key !== key);
  if (next.length !== current.length) writeUserLibrary(next);
}

export function toggleUserLibrary(item: NewUserLibraryItem): boolean {
  const current = readUserLibrary();
  if (current.some((existing) => existing.key === item.key)) {
    writeUserLibrary(current.filter((existing) => existing.key !== item.key));
    return false;
  }
  const entry = { ...item, addedAt: Date.now() } as UserLibraryItem;
  writeUserLibrary([...current, entry]);
  return true;
}

export function useUserLibrary() {
  const [items, setItems] = useState<readonly UserLibraryItem[]>(readUserLibrary);
  useEffect(() => {
    const sync = () => setItems(readUserLibrary());
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === STORAGE_KEY) sync();
    };
    window.addEventListener(EVENT_NAME, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(EVENT_NAME, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const has = useCallback((key: string) => items.some((item) => item.key === key), [items]);
  const add = useCallback((item: NewUserLibraryItem) => addToUserLibrary(item), []);
  const remove = useCallback((key: string) => removeFromUserLibrary(key), []);
  const toggle = useCallback((item: NewUserLibraryItem) => toggleUserLibrary(item), []);

  return { items, has, add, remove, toggle };
}

/** Appends a prompt block beneath whatever the owner has already typed in the active conversation. */
export function appendToDraft(ctx: V4Ctx, text: string): void {
  const activeId = ctx.snap?.activeConversationId;
  const typed = activeId ? readDraft(activeId).trimEnd() : '';
  ctx.draft(typed ? `${typed}\n\n${text}` : text);
}

/** Copies a starter into `.skimpcode/library/<kind>-<slug>` and drafts an agent request to build from it. */
export async function giveStarterToAgent(
  ctx: V4Ctx,
  starter: Pick<WorkspaceStarter, 'slug' | 'kind' | 'name' | 'source'>,
  fileNote = '',
): Promise<void> {
  try {
    const desktop = islxDesktop()?.components;
    if (!desktop) throw new Error('This works in the SkimpCode app.');
    const where = await desktop('give', { slug: starter.slug, kind: starter.kind });
    await giveToSkim(ctx);
    appendToDraft(
      ctx,
      `Build from ${starter.name}, which is in ${where}. Read ${starter.source ? 'its files' : 'its STARTER.md'}${fileNote} first, then bring what fits into this project in its own style. Leave that folder as it is.`,
    );
  } catch (e) {
    ctx.toast(errText(e), 'error');
  }
}

/** Navigates directly to Home › Tools (works whether MissionControl is mounted or about to mount). */
export function openHomeTools(ctx: V4Ctx, close?: () => void): void {
  try {
    localStorage.setItem(HOME_VIEW_KEY, 'tools');
  } catch {
    /* Best-effort persistence. */
  }
  window.dispatchEvent(new CustomEvent(HOME_VIEW_EVENT, { detail: 'tools' }));
  close?.();
  ctx.go('home');
}
