import type { WorkspaceHostClient, WorkspaceSnapshot } from '../workspaceClient';
import type { V4Modal } from './modals';

export type V4PageId = 'home' | 'work' | 'create' | 'vibecheck' | 'jargonaut' | 'night' | 'insights' | 'marketplace' | 'authority' | 'workspaces' | 'profile' | 'settings';
export type SettingsSection = 'account' | 'migration' | 'billing' | 'cloud' | 'providers' | 'mcp' | 'voice' | 'night' | 'composer' | 'authority' | 'repairs' | 'arena' | 'efficiency' | 'runs' | 'appearance' | 'shortcuts' | 'data' | 'advanced';
export type ModeId = 'engineering' | 'creative';

export const V4_PAGES: readonly (readonly [V4PageId, string, string])[] = [
  ['home', 'Home', 'Your dashboard, and everything around your work'],
  ['workspaces', 'Projects', 'Switch project, or open another folder'],
  ['work', 'Work', 'Chat with your agents'],
  ['create', 'Canvas', 'Make photos, videos, songs, logos and documents'],
  ['vibecheck', 'Code Check', 'Find mistakes in AI-written code'],
  ['jargonaut', 'Housekeeping', 'Clear old sessions and free up disk space'],
  ['night', 'Automations', 'Night Shift, schedules, and your phone'],
  ['insights', 'Insights', 'What your agents did, and what it used'],
  ['marketplace', 'Marketplace', 'Add plugins, skills and tools'],
  ['authority', 'Permissions', 'What agents may do without asking'],
];

/** The two places in the Modes title bar, in ⌘1–2 order. */
export const MODE_PAGES = [
  ['home', 'Home', 'Dashboard, Stats, Canvas, Social, Analytics, Latest, Tools and My Business'],
  ['work', 'Command', 'Your agents, the conversation and what needs you'],
] as const;

export const MODES: readonly { readonly id: ModeId; readonly title: string; readonly icon: string; readonly detail: string; readonly note: string }[] = [
  { id: 'engineering', title: 'Workspace', icon: 'terminal', detail: 'Terminal, browser, and agent changes.', note: 'Build with precision' },
  { id: 'creative', title: 'Creative', icon: 'image', detail: 'Video editor and Landing Director.', note: 'Direct the launch' },
];

export const POLICY_LABEL: Readonly<Record<WorkspaceSnapshot['flowPolicy'], string>> = {
  strict: 'Asks about everything',
  flow: 'Follows your rules',
};

/** Everything a page needs from the shell. */
export interface V4Ctx {
  readonly client: WorkspaceHostClient;
  readonly snap: WorkspaceSnapshot;
  go(page: V4PageId): void;
  openMode(mode: ModeId): void;
  toast(message: string, tone?: 'ok' | 'error'): void;
  /** Puts text in the composer and returns to Work. */
  draft(text: string): void;
  modal(next: V4Modal | null): void;
  /** `missing` is called in place of the usual message when the folder is no longer there. */
  openProject(path: string, missing?: () => void): Promise<boolean>;
  /** Opens a project, then one of its files (project-relative) in the Mac's own app for it. */
  openFileIn(root: string, relPath: string, line?: number): Promise<void>;
  /** Opens Settings, scrolled to a section. */
  openSettings(section?: SettingsSection): void;
  readonly selectedCapability: string | null;
  selectCapability(id: string | null): void;
}

/** One line for a batch where some files were left out: names each one and why. */
export const skippedText = (added: number, skipped: readonly string[]): string =>
  `${added ? `Added ${added}. ` : ''}Not added: ${skipped.join(' ')}`;

/** Error text for people: drops Electron's "Error invoking remote method '…': Error:" wrapper. */
export const errText = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
