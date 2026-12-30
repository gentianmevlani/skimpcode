import type {
  ChildProcess,
  ChildProcessByStdio,
  SpawnOptions,
  SpawnOptionsWithStdioTuple,
  StdioNull,
  StdioPipe,
} from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

export function spawnTree(command: string, args: readonly string[], options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>): ChildProcessByStdio<Writable, Readable, Readable>;
export function spawnTree(command: string, args: readonly string[], options: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>): ChildProcessByStdio<null, Readable, Readable>;
export function spawnTree(command: string, args: readonly string[], options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioNull>): ChildProcessByStdio<Writable, Readable, null>;
export function spawnTree(command: string, args: readonly string[], options: SpawnOptionsWithStdioTuple<StdioPipe, StdioNull, StdioPipe>): ChildProcessByStdio<Writable, null, Readable>;
export function spawnTree(command: string, args: readonly string[], options?: SpawnOptions): ChildProcess;
export function stopTree(child: ChildProcess, graceMs?: number): Promise<void>;
export function isStopped(child: ChildProcess): boolean;
export function stopAllTrees(graceMs?: number): Promise<void>;

export interface TreeResult {
  readonly ok: boolean;
  readonly code: number | null;
  readonly output: string;
  readonly durationMs: number;
  readonly timedOut?: boolean;
  readonly error?: string;
}
export function firstFailure(text: string): string;
export function clipOutput(text: string, max?: number): string;
export function runTree(command: string, args: readonly string[], options: Omit<SpawnOptions, 'stdio'> & { readonly signal?: AbortSignal; readonly timeoutMs: number; readonly stopRest?: boolean; readonly input?: string; readonly maxOutput?: number }): Promise<TreeResult>;
