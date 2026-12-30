import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { openInExternalEditor, resolveWholestackRoot } from '../electron/shell-helpers';

describe('shell helpers', () => {
  it('openInExternalEditor catches async ENOENT from missing cursor, falls back to code with --goto, and falls back to openPath', async () => {
    const spawnCalls: Array<[string, readonly string[]]> = [];
    const fakeSpawn = (missing: ReadonlySet<string>) => (bin: string, args: readonly string[]) => {
      spawnCalls.push([bin, args]);
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      queueMicrotask(() => {
        if (missing.has(bin)) child.emit('error', Object.assign(new Error(`spawn ${bin} ENOENT`), { code: 'ENOENT' }));
        else child.emit('spawn');
      });
      return child;
    };
    const openPath = vi.fn(async () => '');

    const resCode = await openInExternalEditor('/repo/src/app.ts:42', undefined, {
      activeRepoRoot: '/repo',
      spawnFn: fakeSpawn(new Set(['cursor'])) as never,
      openPath,
    });
    expect(resCode).toEqual({ ok: true, openedWith: 'code' });
    expect(spawnCalls).toEqual([
      ['cursor', ['--goto', '/repo/src/app.ts:42']],
      ['code', ['--goto', '/repo/src/app.ts:42']],
    ]);

    spawnCalls.length = 0;
    const resLineArg = await openInExternalEditor('/repo/src/app.ts', 17, {
      activeRepoRoot: '/repo',
      spawnFn: fakeSpawn(new Set(['cursor'])) as never,
      openPath,
    });
    expect(resLineArg).toEqual({ ok: true, openedWith: 'code' });
    expect(spawnCalls[1]).toEqual(['code', ['--goto', '/repo/src/app.ts:17']]);

    spawnCalls.length = 0;
    const resFinder = await openInExternalEditor('/repo/src/app.ts:42', undefined, {
      activeRepoRoot: '/repo',
      spawnFn: fakeSpawn(new Set(['cursor', 'code'])) as never,
      openPath,
    });
    expect(resFinder).toEqual({ ok: true, openedWith: 'finder' });
    expect(openPath).toHaveBeenCalledWith('/repo/src/app.ts');
  });

  it('resolveWholestackRoot checks SKIMPCODE_ISL_CORE > JARGONAUT_WHOLESTACK_ROOT > sibling ../wholestack-core > ~/dev/wholestack-core', () => {
    const base = { engineRepoRoot: '/work/skimpcode', homeDir: '/Users/me' };
    expect(
      resolveWholestackRoot({ ...base, env: { SKIMPCODE_ISL_CORE: '/env/isl', JARGONAUT_WHOLESTACK_ROOT: '/env/ws' }, existsSync: () => true }),
    ).toBe('/env/isl');
    expect(
      resolveWholestackRoot({ ...base, env: { JARGONAUT_WHOLESTACK_ROOT: '/env/ws' }, existsSync: () => true }),
    ).toBe('/env/ws');
    expect(
      resolveWholestackRoot({ ...base, env: {}, existsSync: (p) => p === '/work/wholestack-core' }),
    ).toBe('/work/wholestack-core');
    expect(
      resolveWholestackRoot({ ...base, env: {}, existsSync: () => false }),
    ).toBe('/Users/me/dev/wholestack-core');
  });
});
