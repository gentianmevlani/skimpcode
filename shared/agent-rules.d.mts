export type RuleMode = 'allow' | 'ask' | 'block';
export type AgentId = 'claude' | 'codex' | 'antigravity' | 'skimmer';
export interface AgentRule {
  readonly action: string;
  readonly label: string;
  readonly description: string;
  readonly category: 'files' | 'shell' | 'git' | 'secrets' | 'safety';
  readonly mode: RuleMode;
  readonly locked?: true;
  readonly lockedReason?: string;
}
export interface RulesState {
  readonly version: 1;
  /** true: follow the rules. false: ask about everything except reading. */
  readonly follow: boolean;
  readonly rules: Readonly<Record<string, RuleMode>>;
  readonly exceptions: Readonly<Partial<Record<AgentId, Readonly<Record<string, RuleMode>>>>>;
  readonly protected: readonly string[];
  /** The rules set on the old page were already looked at. */
  readonly carriedOver?: true;
}
export interface AgentRun {
  readonly agent: AgentId;
  readonly root: string;
  /** The user's home folder, so that `~/…` paths are understood. */
  readonly home?: string;
  /** The agent works in its own copy of the project, so deleting inside it is only an edit. */
  readonly ownCopy?: boolean;
  /** Whether nothing is at this absolute path yet, and its folder really is in the project. Without it no file counts as new. */
  readonly isNew?: (path: string) => boolean;
  /** The user already said yes to the internet for this run. */
  readonly internet?: boolean;
}
export interface RuleDecision {
  readonly verdict: RuleMode | 'pass';
  readonly action: string;
  readonly label: string;
  /** The part of the command, or the file, that decided it. */
  readonly what: string;
  readonly reason: string;
}
export const AGENT_NAMES: Readonly<Record<AgentId, string>>;
export const RULES: readonly AgentRule[];
export function defaultRules(): RulesState;
export function strictRules(): RulesState;
export function normalizeRules(raw: unknown): RulesState;
export function looserChanges(before: RulesState, after: RulesState): string[];
export function strictest(a: RulesState, b: RulesState): RulesState;
export function isProtected(path: string, patterns: readonly string[]): boolean;
export function isSecretPath(path: string): boolean;
export function isEditTool(tool: string): boolean;
export interface CommitCall { readonly dir: string | null; readonly amend: boolean }
export function commitsIn(run: AgentRun, tool: string, input: Readonly<Record<string, unknown>>): CommitCall[];
export function decide(state: RulesState, run: AgentRun, tool: string, input: Readonly<Record<string, unknown>>): RuleDecision;
