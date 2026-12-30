export interface FunctionCall {
  /** An explicit /local request stays local, including unknown names. */
  readonly reserved: boolean;
  /** Case-sensitive identifiers in execution order, inner function first. */
  readonly names: string[];
  /** Null marks a malformed request. Never execute it or forward known local inputs. */
  readonly args: number[] | null;
}

export function parseFunctionCall(prompt: string): FunctionCall | null;
export function legacySymbolPrefix(capabilityId: string): string | null;

export interface TitleQuestion {
  readonly reserved: boolean;
  readonly title: string;
  readonly args: number | Readonly<Record<string, number>> | null;
}

export function parseTitleQuestion(prompt: string): TitleQuestion | null;
/** Recognizes private intent, including malformed questions. Does not authorize execution. */
export function matchesTitleQuestion(prompt: string, title: string): boolean;
