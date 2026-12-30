/** PKCE (RFC 7636, S256), state and the human-checkable user code. Pure. */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** 43 base64url chars = 256 bits; within RFC 7636's 43..128 verifier alphabet. */
export function createVerifier(): string {
  return randomBytes(32).toString('base64url');
}

export function challengeS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function createState(): string {
  return randomBytes(24).toString('base64url');
}

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
export const USER_CODE = /^[A-HJ-NP-Z]{4}-[0-9]{4}$/;

export function createUserCode(): string {
  let s = '';
  for (let i = 0; i < 4; i++) s += LETTERS[randomInt(LETTERS.length)];
  s += '-';
  for (let i = 0; i < 4; i++) s += String(randomInt(10));
  return s;
}

/** Constant-time string compare (for `state`). */
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}
