/**
 * Persisted OS-level command sandbox settings (`<stateDir>/sandbox-config.json`).
 */
import { join } from 'node:path';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';
import { detectSandboxBackend, SANDBOX_MODES, type SandboxMode } from '../shared/command-sandbox.mjs';

export interface SandboxConfig {
  readonly interactiveMode: SandboxMode;
  readonly interactiveAllowNetwork: boolean;
  readonly unattendedMode: SandboxMode;
  readonly unattendedAllowNetwork: boolean;
  readonly strict: boolean;
  readonly extraWritePaths: readonly string[];
}

export const DEFAULT_SANDBOX_CONFIG: SandboxConfig = Object.freeze({
  interactiveMode: 'off',
  interactiveAllowNetwork: true,
  unattendedMode: 'workspace-write',
  // Claude Code background agents run inside this sandbox and must reach Anthropic; without network they hang.
  unattendedAllowNetwork: true,
  strict: false,
  extraWritePaths: [],
});

const isMode = (v: unknown): v is SandboxMode => typeof v === 'string' && (SANDBOX_MODES as readonly string[]).includes(v);

export class SandboxConfigStore {
  private readonly filePath: string;
  private cached: SandboxConfig;

  constructor(stateDir: string) {
    this.filePath = join(stateDir, 'sandbox-config.json');
    this.cached = this.load();
  }

  private load(): SandboxConfig {
    const raw = readSaved<Partial<SandboxConfig>>(this.filePath, 'sandbox settings');
    return raw ? this.normalize(raw) : DEFAULT_SANDBOX_CONFIG;
  }

  private normalize(raw: Partial<SandboxConfig>): SandboxConfig {
    const extra = Array.isArray(raw.extraWritePaths)
      ? raw.extraWritePaths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0 && !/[\x00\r\n]/.test(p)).slice(0, 32)
      : [...this.cached?.extraWritePaths ?? DEFAULT_SANDBOX_CONFIG.extraWritePaths];
    const base = this.cached ?? DEFAULT_SANDBOX_CONFIG;
    return {
      interactiveMode: isMode(raw.interactiveMode) ? raw.interactiveMode : base.interactiveMode,
      interactiveAllowNetwork: typeof raw.interactiveAllowNetwork === 'boolean' ? raw.interactiveAllowNetwork : base.interactiveAllowNetwork,
      unattendedMode: isMode(raw.unattendedMode) ? raw.unattendedMode : base.unattendedMode,
      unattendedAllowNetwork: typeof raw.unattendedAllowNetwork === 'boolean' ? raw.unattendedAllowNetwork : base.unattendedAllowNetwork,
      strict: typeof raw.strict === 'boolean' ? raw.strict : base.strict,
      extraWritePaths: extra,
    };
  }

  get(): SandboxConfig {
    return this.cached;
  }

  update(patch: Partial<SandboxConfig>): SandboxConfig {
    this.cached = this.normalize(patch);
    writeSaved(this.filePath, this.cached);
    return this.cached;
  }

  status() {
    return {
      ...detectSandboxBackend(),
      config: this.cached,
    };
  }
}
