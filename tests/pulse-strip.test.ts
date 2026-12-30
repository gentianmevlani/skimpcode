// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PULSE_SOURCES, type PulseState, type PulseView } from '../shared/social-pulse';
import { PulseStrip } from '../src/workspace-product/v4/modes/PulseStrip';

it('lists each site still to sign in to, and opens the one that is picked', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'), root = createRoot(host), open = vi.fn(), none = () => undefined;
  const show = (signedIn: readonly string[], on = true) => act(async () => {
    const sources = Object.fromEntries(PULSE_SOURCES.map((s) => [s, signedIn.includes(s) ? 'ok' : 'off'])) as Record<(typeof PULSE_SOURCES)[number], PulseState>;
    const view: PulseView = { items: [], sources };
    root.render(createElement(PulseStrip, { view, now: 'x', on, shut: false, setOn: none, setShut: none, open, bring: async () => 1, setView: none }));
  });
  const rows = () => [...host.querySelectorAll<HTMLButtonElement>('.pu-join button')];

  await show([]);
  expect(rows().map((b) => b.title)).toEqual(['X', 'Reddit', 'Discord', 'Facebook', 'Gmail', 'Outlook Web'].map((n) => `Sign in to ${n}`));
  rows()[4]!.click();
  expect(open).toHaveBeenCalledWith('gmail');

  await show(['x', 'gmail']);
  expect(rows()).toHaveLength(4);
  expect(host.querySelector('.pu-join')!.hasAttribute('data-small')).toBe(true);

  await show([], false);
  expect(rows()).toHaveLength(0);
  await act(async () => root.unmount());
});
