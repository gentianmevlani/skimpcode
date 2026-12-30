import { describe, expect, it, vi } from 'vitest';
import { autoRouteTurn, routeWorkspaceTurn } from '../electron/workspace-routing';
import { parseCallerQuery, sourcePath } from '../packages/workspace-host/src/caller-query.mjs';
import { localCheckId, localCheckRequest } from '../shared/local-workspace-checks';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

describe('local TypeScript caller lookup', () => {
  it.each([
    ['/callers double', 'double', null],
    ['Who calls double?', 'double', null],
    ['/CALLERS Src/price.test.ts#Double', 'Double', 'Src/price.test.ts'],
    ['WHO calls $cost_2 from src/Item.tsx?', '$cost_2', 'src/Item.tsx'],
    ['[Execution Mode: Auto]\n/callers lib/price.cts#Double', 'Double', 'lib/price.cts'],
    ['[Execution Mode: Auto] Who calls _Double from lib/price.mts?', '_Double', 'lib/price.mts'],
    ['/callers app/(marketing)/[id]/@modal/page.tsx#Page', 'Page', 'app/(marketing)/[id]/@modal/page.tsx'],
    ['Who calls loadUser from packages/@skimp/web/routes/[slug].ts?', 'loadUser', 'packages/@skimp/web/routes/[slug].ts'],
  ])('preserves names and paths in %s', (prompt, symbol, path) => {
    expect(parseCallerQuery(prompt!)).toEqual({ valid: true, symbol, path });
    expect(localCheckRequest(prompt!)).toEqual({ id: 'ts-callers', valid: true });
  });

  it('rejects non-source and unsafe paths without a provider fallback', () => {
    for (const path of ['a.js', '.env.ts', '.git/x.ts', '/tmp/x.ts', '../x.ts', 'src/../x.ts', 'src/./x.ts',
      'src//x.ts', 'node_modules/x.ts', 'lib/NODE_MODULES/x.ts', 'a.ts#x', 'src\\x.ts', 'C:/x.ts', 'code secret.ts',
      'x\ny.ts', 'x\0.ts', 'x%2fy.ts', 'a'.repeat(510) + '.ts']) {
      expect(sourcePath(path), path).toBe(false);
      for (const prompt of [`/callers ${path}#Double`, `Who calls Double from ${path}?`]) {
        expect(parseCallerQuery(prompt), prompt).toEqual({ valid: false });
        expect(localCheckId(prompt)).toBe('ts-callers');
      }
    }
  });

  it('keeps explicit syntax private and ordinary conversation available', () => {
    for (const prompt of ['/callers', '/callers Foo()', '/callers 123foo', '/callers café', '/callers A.b',
      '/callers src/x.ts#', '/callers ' + 'x'.repeat(129), '/callers x\nthen change it', '/callers\nx',
      '/callers x\u2028fix', '/callers x and edit it', 'undo /callers x', 'Explain /callers x', '/callers:private']) {
      expect(localCheckRequest(prompt), prompt).toEqual({ id: 'ts-callers', valid: false });
    }
    for (const prompt of ['Who calls me?', 'Who calls this function?', 'Who calls double? Then refactor it.',
      'Review who calls double', 'Explain the callers of double', 'Who calls double\nand why?', '/callers-list x']) {
      expect(parseCallerQuery(prompt), prompt).toBeNull();
      expect(localCheckId(prompt)).toBeNull();
    }
  });

  it('refuses direct provider, handoff and legacy routes when the controller is bypassed', async () => {
    const root = '/unused';
    const engine = vi.fn();
    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const run = createDesktopProviderRouter({ stateDir: root, getActiveRepoRoot: () => root })['claude-code'];
    const refusal = { code: 'LOCAL_CHECK_UNAVAILABLE', modelInvoked: false, tokensUsed: 0 };
    for (const prompt of ['/callers src/private.ts#example', '/callers invalid=private', 'Who calls private?',
      '/references src/private.ts#example', 'Where is private defined?', 'Which tests reference private?']) {
      const result = await autoRouteTurn(prompt, root, []);
      expect(result).toMatchObject({ kind: 'unavailable' });
      expect(JSON.stringify(result)).not.toContain('private');
      expect(await routeWorkspaceTurn(prompt, root, [], engine, async () => false)).toMatchObject({ kind: 'local', ok: false });
      await expect(run({ prompt })).rejects.toMatchObject(refusal);
      await expect(run({ prompt: 'wrapper', request: prompt })).rejects.toMatchObject(refusal);
      await expect(run({ prompt, request: 'public' })).rejects.toMatchObject(refusal);
      await expect(run({ prompt: 'public', freshPrompt: prompt })).rejects.toMatchObject(refusal);
      await expect(run({ prompt: 'public', steeredInstructions: [prompt] })).rejects.toMatchObject(refusal);
    }
    expect(engine).not.toHaveBeenCalled();
  });
});
