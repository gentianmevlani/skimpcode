import type { DesktopAuthSnapshot } from './morf-auth';

export interface Receipt {
  id: string;
  name: string;
  created: string;
  counts: [string, number][];
  desktop: string[];
  redactions: number;
  omitted: number;
  backup: boolean;
}
export interface MorfState {
  auth: DesktopAuthSnapshot;
  installed: boolean;
  receipts: Receipt[];
  damaged: string[];
  preview?: Receipt;
  page?: { rows: string[]; total: number };
  message?: string;
}
export type MorfAction = 'status' | 'signIn' | 'cancel' | 'refresh' | 'signOut' | 'portal' | 'voice' | 'preview' | 'import' | 'undo' | 'read';
export interface MorfRequest { action: MorfAction; id?: string; table?: string; offset?: number }
