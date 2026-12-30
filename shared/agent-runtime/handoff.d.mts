export interface HandoffStoppedTurn {
  readonly prompt?: string;
  readonly providerId?: string | null;
  readonly partialText?: string | null;
  readonly assistantText?: string | null;
  readonly error?: string | null;
  readonly modifiedFiles?: readonly string[];
  readonly toolCalls?: readonly {
    readonly name?: string;
    readonly target?: string;
    readonly ok?: boolean;
    readonly source?: string;
    readonly todos?: readonly { readonly text?: string; readonly content?: string; readonly status?: string; readonly completed?: boolean }[];
  }[];
}

export function handoffProviderLabel(id: string | null | undefined): string;
export function buildHandoffNote(
  stopped: readonly HandoffStoppedTurn[],
  files?: readonly string[],
  labelOf?: (id: string | null | undefined) => string,
  reasonPhrase?: string,
): string;
