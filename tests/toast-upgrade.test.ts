// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useToast } from '../src/workspace-product/v4/toast';

it('offers the upgrade beside an error about the paid agent, and nowhere else', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let say!: (message: string, tone?: 'ok' | 'error') => void;
  function Shell() {
    const [toast, box] = useToast((text, tell) => (/SKIM1/.test(text) ? createElement('button', { className: 'upgrade', onClick: () => tell('Opening Stripe') }) : null));
    say = toast;
    return box;
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(createElement(Shell)));
  await act(async () => say('Could not open the file.', 'error'));
  expect(host.querySelector('.upgrade')).toBeNull();
  await act(async () => say('Agent SKIM1.0 needs a seat.', 'error'));
  await act(async () => host.querySelector<HTMLButtonElement>('.upgrade')!.click());
  expect(host.textContent).toContain('Opening Stripe');
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
