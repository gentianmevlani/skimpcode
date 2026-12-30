export type SupportedAgent = 'claude-code' | 'codex';
export const ACCOUNT_ENV: Readonly<Record<SupportedAgent, string>>;
export const DEFAULT_ACCOUNT: AgentAccount;

export interface AgentAccount {
  readonly id: string;
  readonly label: string;
  /** Profile folder; absent for your normal login. */
  readonly dir?: string;
  /** Optional email address associated with this profile. */
  readonly email?: string;
  /** Only on the API-key account: never written to the accounts file. */
  readonly apiKey?: string;
}

export interface StoredAccountsFile {
  accounts: Record<string, AgentAccount[]>;
  emails: string[];
}

export interface LoginState {
  threads: Record<string, string>;
  usage: { a: string; t: number; n: number }[];
  /** When to try each login again. */
  out: Record<string, number>;
  /** When each limit ends, where the agent said so. */
  resets: Record<string, number>;
  signedOut: Record<string, number>;
}

export type AccountStatus = 'ready' | 'out' | 'signed-out';

/** `resetAt` is null when the agent did not say when the limit ends. */
export interface LoginLimit {
  readonly resetAt: number | null;
  readonly retryAt: number;
}

export function isSupportedAgent(agent: string): agent is SupportedAgent;
export function normalizeEmail(raw: unknown): string | null;
export function accountsFile(home?: string): string;
export function readStore(file: string): StoredAccountsFile;
export function listAccounts(agent: string, file?: string): AgentAccount[];
export function accountEnv(agent: string, account: AgentAccount): Record<string, string>;
export function readState(file: string): LoginState;
export function writeState(file: string, state: LoginState, now: number): void;
export function accountKey(agent: string, id: string): string;
export function accountOrder(agent: string, thread?: string | null, now?: number, file?: string): AgentAccount[];
export function markOut(agent: string, id: string, now?: number, file?: string, resetAt?: number | null, wait?: number): LoginLimit;
export function markSignedOut(agent: string, id: string, now?: number, file?: string): void;
export function markGood(
  agent: string,
  id: string,
  run?: { readonly thread?: string | null; readonly tokens?: number; readonly cached?: number },
  now?: number,
  file?: string,
): void;
export function threadFromOtherAccount(thread: string | null | undefined, id: string, file?: string, agent?: string): boolean;
export function accountStatus(
  agent: string,
  now?: number,
  file?: string,
): { id: string; status: AccountStatus; outUntil: number | null; resetAt: number | null; retryAt: number | null; recentTokens: number }[];
