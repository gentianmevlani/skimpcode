/**
 * Whether the business's Workspace is up, and on which maker's tab. Its own file, so the Make panel (and Morf) can open it
 * without loading the board.
 */
import { createStore } from '../widget-runtime/registry';
import type { MakerId } from './makers';

export interface WorkspaceOpen {
  readonly open: boolean;
  /** The maker whose tab it opens on; null opens the business's board as it was left. */
  readonly maker: MakerId | null;
}

export const workspacePanel = createStore<WorkspaceOpen>({ open: false, maker: null });
export const openWorkspace = (maker: MakerId | null = null): void => workspacePanel.set({ open: true, maker });
export const closeWorkspace = (): void => workspacePanel.set((now) => (now.open ? { ...now, open: false } : now));
