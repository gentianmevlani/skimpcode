// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectedRows } from '../src/workspace/morf-business/apps/desktop/src/connected/ConnectedRows';
import { connected, resetConnected } from '../src/workspace/morf-business/apps/desktop/src/connected/sync';
import { SquareRow } from '../src/workspace/morf-business/apps/desktop/src/square/SquareConnection';
import { resetSquare, square } from '../src/workspace/morf-business/apps/desktop/src/square/sync';
import { HeldStore } from '../src/workspace/morf-business/apps/desktop/src/data/StoreProvider';

const suiteHook = vi.hoisted(() => ({
  onConnect: null as ((id: string) => void) | null,
}));

vi.mock('@skimpcode/my-business', () => ({
  MyBusinessSuite: ({ onConnect }: { onConnect: (id: string) => void }) => {
    suiteHook.onConnect = onConnect;
    const store = { tenantId: 't1', query: async () => ({ rows: [] }), close: async () => undefined };
    return createElement(
      HeldStore,
      { store: store as never },
      createElement(
        'div',
        null,
        createElement('button', { type: 'button', 'data-testid': 'open-composio', onClick: () => onConnect('composio') }, 'Open Composio'),
        createElement('button', { type: 'button', 'data-testid': 'open-stripe', onClick: () => onConnect('stripe') }, 'Open Stripe'),
        createElement('ul', null, createElement(ConnectedRows), createElement(SquareRow)),
      ),
    );
  },
}));

import { MyBusinessPage } from '../src/workspace-product/v4/my-business';

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  localStorage.clear();
  resetConnected();
  resetSquare();
  suiteHook.onConnect = null;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  delete (window as { morfConnected?: unknown }).morfConnected;
  delete (window as { morfSquare?: unknown }).morfSquare;
  delete (window as { islx?: unknown }).islx;
  vi.unstubAllGlobals();
});

describe('My Business connected apps', () => {
  it('shows the Stripe row with Add Stripe key when Stripe needs a key', async () => {
    const status = vi.fn(async (source: string) => ({ state: source === 'stripe' ? 'needs-key' : 'not-connected' }));
    (window as { morfConnected?: unknown }).morfConnected = { status, connect: vi.fn(), pull: vi.fn() };
    const store = { tenantId: 't1', query: async () => ({ rows: [] }), close: async () => undefined };

    await act(async () => {
      root.render(createElement(HeldStore, { store: store as never }, createElement('ul', null, createElement(ConnectedRows))));
    });
    await act(async () => { await Promise.resolve(); });

    const stripeRow = host.querySelector('li[data-service="stripe"]');
    expect(stripeRow).not.toBeNull();
    expect(stripeRow?.textContent).toContain('Stripe');
    expect(stripeRow?.textContent).toContain('Add Stripe key');
  });

  it('refreshes connected and Square row statuses immediately after saving a key in MyBusinessPage', async () => {
    let composioSaved = false;
    let stripeSaved = false;
    const connectedStatus = vi.fn(async (source: string) => {
      if (source === 'stripe') return { state: stripeSaved ? 'connected' : 'needs-key' };
      return { state: composioSaved ? 'not-connected' : 'needs-key' };
    });
    const squareStatus = vi.fn(async () => ({ state: composioSaved ? 'not-connected' : 'needs-key' }));
    (window as { morfConnected?: unknown }).morfConnected = { status: connectedStatus, connect: vi.fn(), pull: vi.fn() };
    (window as { morfSquare?: unknown }).morfSquare = { status: squareStatus, connect: vi.fn(), pull: vi.fn() };

    const catalog = [
      { id: 'composio', name: 'Composio', description: 'Composio key', connected: false, fields: [{ key: 'apiKey', label: 'API key', secret: true }] },
      { id: 'stripe', name: 'Stripe', description: 'Stripe key', connected: false, fields: [{ key: 'apiKey', label: 'Secret key', secret: true }] },
    ];
    const feedsConnect = vi.fn(async (id: string) => {
      if (id === 'composio') composioSaved = true;
      if (id === 'stripe') stripeSaved = true;
      return catalog.map((c) => (c.id === id ? { ...c, connected: true } : c));
    });
    (window as { islx?: unknown }).islx = {
      providerKeys: async () => ({}),
      feedsCatalog: async () => catalog,
      feedsConnect,
    };

    await act(async () => {
      root.render(createElement(MyBusinessPage, { inPanel: true }));
    });
    for (let n = 0; n < 5 && !host.querySelector('[data-testid="open-composio"]'); n++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
    }

    expect(connected.get().quickbooks.state).toBe('needs-key');
    expect(square.get().state).toBe('needs-key');

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="open-composio"]')!.click();
    });
    const input = host.querySelector<HTMLInputElement>('form.iw-key input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'comp_test_123');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      host.querySelector<HTMLFormElement>('form.iw-key')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(feedsConnect).toHaveBeenCalledWith('composio', { apiKey: 'comp_test_123' });
    expect(connected.get().quickbooks.state).toBe('not-connected');
    expect(connected.get().shopify.state).toBe('not-connected');
    expect(square.get().state).toBe('not-connected');
    expect(connected.get().stripe.state).toBe('needs-key');

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="open-stripe"]')!.click();
    });
    const stripeInput = host.querySelector<HTMLInputElement>('form.iw-key input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(stripeInput, 'rk_test_456');
      stripeInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      host.querySelector<HTMLFormElement>('form.iw-key')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(feedsConnect).toHaveBeenCalledWith('stripe', { apiKey: 'rk_test_456' });
    expect(connected.get().stripe.state).toBe('connected');
  });
});
