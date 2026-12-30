/**
 * Where the desktop's account tokens live: one file in userData holding
 * Electron safeStorage ciphertext (macOS Keychain / Windows DPAPI / libsecret).
 * Never plaintext on disk, never sent to the renderer, never logged. If the
 * keychain is unavailable nothing is written and the sign-in lasts until quit.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { DesktopAccount } from '../../shared/morf-auth.js';
interface SecretBox { available(): boolean; encrypt(plain: string): Buffer; decrypt(cipher: Buffer): string }

export interface StoredTokens {
  readonly accessToken: string;
  readonly accessExpiresAt: number;
  readonly refreshToken: string;
  readonly refreshExpiresAt: number;
  readonly account: DesktopAccount | null;
}

interface VaultFile {
  readonly version: 1;
  readonly origin: string;
  /** base64 of safeStorage ciphertext of JSON(StoredTokens). */
  readonly blob: string;
}

export const VAULT_FILE = 'desktop-auth.json';

export class TokenVault {
  private readonly file: string;

  constructor(userDataDir: string, private readonly box: SecretBox, private readonly origin: string) {
    this.file = join(userDataDir, VAULT_FILE);
  }

  available(): boolean {
    try {
      return this.box.available();
    } catch {
      return false;
    }
  }

  /** The saved tokens for this origin, or null (none, other origin, unreadable, keychain locked). */
  load(): StoredTokens | null {
    if (!existsSync(this.file) || !this.available()) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<VaultFile>;
      if (parsed.version !== 1 || parsed.origin !== this.origin || typeof parsed.blob !== 'string') return null;
      const t = JSON.parse(this.box.decrypt(Buffer.from(parsed.blob, 'base64'))) as StoredTokens;
      if (typeof t.accessToken !== 'string' || typeof t.refreshToken !== 'string') return null;
      return t;
    } catch {
      return null;
    }
  }

  /** True when written. False (nothing written) when the keychain is unavailable. */
  save(tokens: StoredTokens): boolean {
    if (!this.available()) return false;
    const data: VaultFile = { version: 1, origin: this.origin, blob: this.box.encrypt(JSON.stringify(tokens)).toString('base64') };
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    renameSync(tmp, this.file);
    return true;
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}
