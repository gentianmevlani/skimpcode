// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Deploy } from '../src/workspace-product/v4/modes/Deploy';
import type { V4Ctx } from '../src/workspace-product/v4/model';

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const railway = vi.fn();
const draft = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  railway.mockReset();
  draft.mockReset();
  (window as unknown as { islx: unknown }).islx = { providerKeys: vi.fn(), railway };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.unstubAllGlobals();
});

it('reloads Railway status, project name, domains and logs when switching workspaces', async () => {
  let activeRepo = '/tmp/alpha';
  railway.mockImplementation(async (op: string) => {
    if (op === 'status') {
      return activeRepo === '/tmp/alpha'
        ? {
            installed: true,
            workspaces: [{ id: 'w1', name: 'Ana' }],
            needs: { database: false, settings: ['ALPHA_KEY'] },
            site: { projectId: 'p-alpha', name: 'alpha-live', url: 'https://alpha.up.railway.app', state: 'live' },
            doing: null,
          }
        : {
            installed: true,
            workspaces: [{ id: 'w1', name: 'Ana' }],
            needs: { database: true, settings: ['BETA_KEY'] },
            site: null,
            doing: null,
          };
    }
    if (op === 'domains') return [{ domain: 'alpha.up.railway.app', own: false, ready: true, records: [] }];
    if (op === 'logs') return 'alpha ready on 3000';
    return undefined;
  });

  const renderFor = (name: string, repoPath: string) =>
    act(async () => {
      activeRepo = repoPath;
      root.render(createElement(Deploy, { ctx: { draft, toast: vi.fn(), snap: { project: { name, repoPath } } } as unknown as V4Ctx }));
    });

  await renderFor('alpha', '/tmp/alpha');
  await act(async () => undefined);
  expect(host.textContent).toContain('alpha-live');
  expect(host.textContent).toContain('alpha ready on 3000');
  expect(host.textContent).toContain('ALPHA_KEY');

  await renderFor('beta', '/tmp/beta');
  await act(async () => undefined);
  expect(host.textContent).not.toContain('alpha-live');
  expect(host.textContent).not.toContain('alpha ready on 3000');
  expect(host.textContent).toContain('BETA_KEY');
  const nameInput = host.querySelector<HTMLInputElement>('form input[maxlength="50"]')!;
  expect(nameInput.value).toBe('beta');

  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="deploy-go"]')!.click();
  });
  expect(railway).toHaveBeenCalledWith('deploy', {
    name: 'beta',
    workspace: 'w1',
    database: true,
    settings: [],
  });
});
