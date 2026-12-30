import type { RulesState } from './agent-rules.mjs';
export interface RulesStore {
  /** The rules in force. "Ask about everything" while `problem()` is set. */
  get(): RulesState;
  /** Why the saved rules can't be used, in plain words, or null. */
  problem(): string | null;
  /** Throws when the file can't be written; the old rules then stay in force. */
  save(next: RulesState): void;
  close(): void;
}
export function rulesDir(): string;
export function openRules(dir?: string, onTampered?: () => void): RulesStore;
