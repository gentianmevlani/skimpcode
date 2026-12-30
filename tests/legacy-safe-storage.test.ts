import { createCipheriv, pbkdf2Sync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ safeStorage: {} }));
const { chromiumDecrypt } = await import('../electron/legacy-safe-storage');

const encrypt = (text: string, password: string) => {
  const c = createCipheriv('aes-128-cbc', pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1'), Buffer.alloc(16, ' '));
  return Buffer.concat([Buffer.from('v10'), c.update(text), c.final()]);
};

describe('chromiumDecrypt (pre-rename Keychain secrets)', () => {
  it('reads what Chromium encrypted with the same password', () => {
    expect(chromiumDecrypt(encrypt('-----BEGIN PRIVATE KEY-----', 'old'), 'old')).toBe('-----BEGIN PRIVATE KEY-----');
  });
  it('refuses a wrong password or a foreign format', () => {
    expect(chromiumDecrypt(encrypt('secret', 'old'), 'new')).toBeNull();
    expect(chromiumDecrypt(Buffer.from('v11xxxxxxxxxxxxxxxxxx'), 'old')).toBeNull();
  });
});
