import type { KeyObject } from 'node:crypto';

export interface AscensionChange {
  path: string;
  start: number;
  end: number;
  after: string;
  before?: string;
  line?: number;
  column?: number;
}

export interface AscensionHistory {
  list(): Record<string, unknown>[];
  reserve(sourceHash: string): boolean;
  admit(operator: Record<string, unknown>, proof: Record<string, unknown>): boolean;
}

export declare function operatorHistory(
  directory: string,
  keys: { publicKeyPem: string; publicKey?: KeyObject | string; privateKey?: KeyObject | string },
): AscensionHistory;

export interface AscensionProblem {
  kind: 'module' | 'graph' | 'layout';
  /** Host-supplied immutable origin for cross-repository learning. */
  repository?: string;
  sources: ReadonlyMap<string, string>;
  entry: string;
  exportName?: string;
  trace: readonly string[];
  faultSliceFiles?: Iterable<string>;
  parseCss?: (source: string) => unknown;
}

export type AscensionTeacher = (request: {
  problem: AscensionProblem;
  sites?: readonly Omit<AscensionChange, 'after'>[];
  signal: AbortSignal;
}) => Promise<{
  model: string;
  promptTokens: number;
  completionTokens: number;
  patch: { caller: string; dependency: string } | { edits: AscensionChange[] };
}>;

export interface AscensionOptions {
  history: AscensionHistory;
  repository?: string;
  teacher?: AscensionTeacher;
  /** Returns zero-based failing probe indices, flattened in guard order. */
  oracle(files: ReadonlyMap<string, string>, guards: readonly {
    file: string;
    exportName: string;
    deps: readonly string[];
    probes: readonly { args: readonly unknown[]; expected: unknown }[];
  }[]): Promise<{ failureIndices: number[] }>;
  /** Enable multi-hunk proposals and require clean strict TypeScript diagnostics. */
  graph?: boolean;
  readOnly?: readonly string[];
  faultSliceFiles?: Iterable<string>;
}

export declare function patchedBatch(
  sources: ReadonlyMap<string, string>,
  changes: readonly AscensionChange[],
): { path: string; before: string; after: string }[];

export declare function ascend(request: {
  problem: AscensionProblem;
  history: AscensionHistory;
  cold: string;
  teacher?: AscensionTeacher;
  current?: () => boolean;
  check(changes: AscensionChange[]): Promise<{ verdict: 'PASS' | 'FAIL' | 'UNKNOWN'; evidence?: unknown }>;
}): Promise<{ calls: number; tokens: number } & (
  | { route: 'abstain'; reason: string }
  | { route: 'transfer' | 'taught'; changes: AscensionChange[]; operatorHash: string;
      ablations: { file: string; count: number; evidence?: unknown }[]; evidence?: unknown }
)>;

export type HistoricalExample = Pick<Parameters<typeof ascend>[0], 'problem' | 'history' | 'check' | 'current'> & {
  operatorHash: string;
};
export declare function admitGeneralization(request: {
  left: HistoricalExample;
  right: HistoricalExample;
  history: AscensionHistory;
}): Promise<{admitted: false; reason:string} | {
  admitted:true; operatorHash:string; replays: Awaited<ReturnType<typeof ascend>>[];
}>;
