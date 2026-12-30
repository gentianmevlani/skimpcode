import type { Stats } from 'node:fs';

export type SandboxMode = 'off' | 'read-only' | 'workspace-write';
export type SandboxBackend = 'seatbelt' | 'bubblewrap' | 'none';

export const SANDBOX_MODES: readonly SandboxMode[];
export const DEFAULT_DENIED_HOME_SUBPATHS: readonly string[];

export interface SandboxDetection {
  readonly available: boolean;
  readonly backend: SandboxBackend;
  readonly binary: string | null;
  readonly reason?: string;
}

export interface SandboxOptions {
  readonly workspaceRoot: string;
  readonly cwd?: string;
  readonly mode?: SandboxMode;
  readonly allowNetwork?: boolean;
  /**
   * Without the network, still lets a command run local servers and connect to them, as tests often do, and use sockets in
   * the folders it is given. On a Mac it then cannot reach sockets of other programs, or have the system open or control an app.
   */
  readonly allowLocalhost?: boolean;
  readonly allowTmpWrite?: boolean;
  readonly extraWritePaths?: readonly string[];
  /** Agent CLI state (login, transcripts): writable in every mode, unlike `extraWritePaths`. */
  readonly statePaths?: readonly string[];
  /** Never writable, also inside a folder that is. */
  readonly readOnlyPaths?: readonly string[];
  readonly denyPaths?: readonly string[];
  readonly allowPaths?: readonly string[];
  /** macOS: may open terminals of its own (and use only those). */
  readonly allowPty?: boolean;
  readonly homeDir?: string;
  readonly strict?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly hasFile?: (path: string) => boolean;
  readonly statFn?: (path: string) => Stats;
  readonly detected?: SandboxDetection;
}

export interface WrappedSpawn {
  readonly command: string;
  readonly args: string[];
  readonly sandboxed: boolean;
  readonly backend: SandboxBackend;
  readonly mode: SandboxMode;
  readonly networkAllowed: boolean;
  readonly profile?: string;
  readonly reason?: string;
}

export class SandboxUnavailableError extends Error {
  readonly code: 'SANDBOX_UNAVAILABLE';
  readonly backend: SandboxBackend;
  constructor(message: string, backend?: SandboxBackend);
}

export function detectSandboxBackend(platform?: NodeJS.Platform, hasFile?: (path: string) => boolean): SandboxDetection;
export function resolveDeniedPaths(opts?: {
  readonly homeDir?: string;
  readonly denyPaths?: readonly string[];
  readonly allowPaths?: readonly string[];
  /** macOS: may open terminals of its own (and use only those). */
  readonly allowPty?: boolean;
}): string[];
export function buildSeatbeltProfile(opts: SandboxOptions): string;
export function buildBubblewrapArgs(command: string, args?: readonly string[], opts?: SandboxOptions): string[];
export function agySandboxAccess(homeDir?: string): Required<Pick<SandboxOptions, 'statePaths' | 'allowPty' | 'allowPaths' | 'readOnlyPaths'>>;
export function wrapSpawnWithSandbox(command: string, args?: readonly string[], options?: SandboxOptions): WrappedSpawn;
