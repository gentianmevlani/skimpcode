import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildIndex, chunkFile, indexStatus, searchIndex, tokens, type Embedder } from '../electron/semantic-index';

let root = '';
let state = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sem-repo-'));
  state = mkdtempSync(join(tmpdir(), 'sem-state-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, 'auth.ts'), 'export function verifyUserPassword(hash: string, plain: string) {\n  return bcrypt.compare(plain, hash);\n}\n');
  writeFileSync(join(root, 'cart.ts'), 'export function addItemToCart(cart, item) {\n  cart.items.push(item);\n}\n');
  writeFileSync(join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0, 0]));
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(state, { recursive: true, force: true }); });

// Fake embedder: two "concepts" so meaning can win where words don't overlap.
const fake: Embedder = {
  id: 'fake',
  embed: async (texts) => texts.map((t) => (/password|login|sign in|bcrypt/i.test(t) ? [1, 0] : [0, 1])),
};

describe('semantic index', () => {
  it('splits identifiers and chunks with overlap', () => {
    expect(tokens('verifyUserPassword snake_case')).toEqual(['verify', 'user', 'password', 'snake', 'case']);
    const c = chunkFile('a.ts', Array.from({ length: 130 }, (_, i) => `l${i}`).join('\n'));
    expect(c.map((x) => [x.start, x.end])).toEqual([[1, 60], [51, 110], [101, 130]]);
  });

  it('makes its own keyword index on the first search, and notices files changed since', async () => {
    expect((await searchIndex(state, root, 'add item to cart', null))![0]!.path).toBe('cart.ts');
    writeFileSync(join(root, 'refund.ts'), 'export function refundOrder(order) {\n  return order.refund();\n}\n');
    expect((await searchIndex(state, root, 'refund order', null))![0]!.path).toBe('refund.ts');
  });

  it('says there is no index for a folder that is not a repository', async () => {
    expect(await searchIndex(state, state, 'cart', null)).toBeNull();
  });

  it('ranks by keywords without an embedder and skips binaries', async () => {
    const built = await buildIndex(state, root, null);
    expect(built.files).toBe(2);
    const hits = await searchIndex(state, root, 'add item to cart', null);
    expect(hits![0]!.path).toBe('cart.ts');
  });

  it('finds code by meaning when words do not match, and reuses unchanged vectors', async () => {
    await buildIndex(state, root, fake);
    const hits = await searchIndex(state, root, 'where do users sign in', fake);
    expect(hits![0]!.path).toBe('auth.ts');
    const again = await buildIndex(state, root, fake);
    expect(again.embedded).toBe(0);
    expect(indexStatus(state, root)).toMatchObject({ built: true, model: 'fake', files: 2 });
  });
});
