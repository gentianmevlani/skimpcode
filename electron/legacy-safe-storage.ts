/**
 * Secrets written before the app was renamed ISLX -> SkimpCode. Electron's safeStorage keys its macOS Keychain entry by
 * app name ("<name> Safe Storage"), so after the rename it cannot read anything the old name encrypted (the signing key,
 * the account, saved API keys) and throws. `decryptSecret` tries the current entry first, then the old one, using
 * Chromium's own macOS format: "v10" + AES-128-CBC, key = PBKDF2-SHA1(password, "saltysalt", 1003 rounds), IV of 16 spaces.
 * Reading the old entry goes through /usr/bin/security, so macOS asks the owner once (Always Allow keeps it quiet).
 * Callers that own a file re-encrypt what they read, so each secret is migrated the first time it is used.
 */
import { execFileSync } from 'node:child_process';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { safeStorage } from 'electron';

const LEGACY_SERVICES = [
  { service: 'ISLX Safe Storage', account: 'ISLX Key' },
  { service: 'Jargonaut Safe Storage', account: 'Jargonaut Key' },
] as const;

/** Chromium's macOS OSCrypt decryption with a given Keychain password; null when it does not fit. */
export function chromiumDecrypt(cipher: Buffer, password: string): string | null {
  if (cipher.length < 3 + 16 || cipher.subarray(0, 3).toString('latin1') !== 'v10') return null;
  try {
    const key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
    const d = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
    return Buffer.concat([d.update(cipher.subarray(3)), d.final()]).toString('utf8');
  } catch {
    return null; // wrong key: bad padding
  }
}

// One Keychain read per old entry per launch; a refusal is remembered so the owner is not asked again.
const passwords = new Map<string, string | null>();
/** Lets the old entries be asked for again, after the owner chose to try once more. */
export function forgetRefusals(): void {
  for (const [service, pw] of passwords) if (pw === null) passwords.delete(service);
}
function legacyPassword(service: string, account: string): string | null {
  if (!passwords.has(service)) {
    let pw: string | null = null;
    try {
      pw = execFileSync('/usr/bin/security', ['find-generic-password', '-w', '-s', service, '-a', account], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
    } catch {
      pw = null;
    }
    passwords.set(service, pw);
  }
  return passwords.get(service)!;
}

/** Decrypt with the current safeStorage; else with the pre-rename Keychain entry. `migrated` says the old one was used. */
export function decryptSecretWithInfo(cipher: Buffer): { text: string; migrated: boolean } {
  try {
    return { text: safeStorage.decryptString(cipher), migrated: false };
  } catch (err) {
    if (process.platform === 'darwin') {
      for (const { service, account } of LEGACY_SERVICES) {
        const pw = legacyPassword(service, account);
        const text = pw ? chromiumDecrypt(cipher, pw) : null;
        if (text !== null) return { text, migrated: true };
      }
    }
    throw err;
  }
}

export const decryptSecret = (cipher: Buffer): string => decryptSecretWithInfo(cipher).text;
