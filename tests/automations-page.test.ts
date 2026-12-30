// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cronMatches } from '../electron/automations';
import { AutomationsPage, cronFor, describeTrigger } from '../src/workspace-product/v4/automations';
import { V4_PAGES } from '../src/workspace-product/v4/model';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const toast = vi.fn();
const ctx = { toast, go: vi.fn(), snap: { project: { name: 'shop', repoPath: '/code/shop' } } } as never;

const nightly = {
  id: 'auto_1', name: 'Morning tests', enabled: true, workspaceRoot: '/code/other', cooldownSec: 45,
  trigger: { kind: 'cron', expression: '0 9 * * 1-5' }, action: { kind: 'background-agent', provider: 'codex', prompt: 'Run the tests' },
  createdAtIso: '2026-12-01T00:00:00.000Z', updatedAtIso: '2026-12-01T00:00:00.000Z',
};
const off = {
  running: false, localUrl: null, lanUrl: null, tunnelUrl: null, pairingUrl: null, pairingQr: null,
  pairingToken: 'tok', pendingApprovalCount: 0, connectedClients: 0, cloudflaredAvailable: false,
};
const onWifi = { ...off, running: true, localUrl: 'http://127.0.0.1:5', lanUrl: 'http://192.168.1.9:5', pairingUrl: 'http://192.168.1.9:5#token=tok', pairingQr: 'data:image/png;base64,AAAA', connectedClients: 1 };

const automations = vi.fn(async (op: string, payload?: Record<string, unknown>): Promise<unknown> =>
  op === 'list' ? { automations: [nightly], runs: [], webhookBaseUrl: null } : { ...nightly, ...payload });
const remoteCompanion = vi.fn(async (op: string): Promise<unknown> => (op === 'start' ? onWifi : off));

const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name)!;
const press = (name: string) => act(async () => { button(name).click(); });
const type = (label: string, value: string) => act(async () => {
  const el = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
});

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  vi.stubGlobal('islx', { providerKeys: async () => [], automations, remoteCompanion, onAutomationRun: () => () => undefined });
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(createElement(AutomationsPage, { ctx })); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.unstubAllGlobals();
});

describe('schedules in plain words', () => {
  it('writes the cron line for a repeat and a time', () => {
    expect(cronFor('weekdays', '09:05')).toBe('5 9 * * 1-5');
    expect(cronFor('daily', '18:30')).toBe('30 18 * * *');
    expect(cronFor('weekly', '08:00')).toBe('0 8 * * 1');
    expect(cronFor('hourly', '08:15')).toBe('15 * * * *');
    expect(cronMatches(cronFor('weekdays', '09:05'), new Date(2026, 11, 16, 9, 5))).toBe(true);
  });

  it('reads a trigger back, and shows a cron line it has no words for as it is', () => {
    expect(describeTrigger({ kind: 'cron', expression: '5 9 * * 1-5' })).toBe('Weekdays at 09:05');
    expect(describeTrigger({ kind: 'cron', expression: '*/7 3 1 * *' })).toBe('*/7 3 1 * *');
    expect(describeTrigger({ kind: 'webhook', source: 'github', secret: 'x' })).toBe('When GitHub calls');
    expect(describeTrigger({ kind: 'watch', rule: { id: 'r', pattern: 'Build failed' } })).toBe('When “Build failed” is on screen');
  });
});

describe('Automations page', () => {
  it('is one entry in the menu, opening on Night Shift with schedules and the phone beside it', () => {
    expect(V4_PAGES.filter(([, label]) => /Automations|Night Shift/.test(label))).toHaveLength(1);
    expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['Night Shift', 'Schedules', 'Phone']);
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('Night Shift');
  });

  it('adds a schedule for the open project without asking for a cron line', async () => {
    await press('Schedules');
    expect(host.textContent).toContain('Morning tests');
    expect(host.textContent).toContain('Weekdays at 09:00');
    await type('What should it do?', 'Update the changelog');
    await type('How often', 'daily');
    await type('Time', '18:30');
    await press('Add automation');
    expect(automations).toHaveBeenCalledWith('upsert', {
      name: 'Update the changelog',
      trigger: { kind: 'cron', expression: '30 18 * * *' },
      action: { kind: 'background-agent', provider: 'claude', prompt: 'Update the changelog' },
    });
  });

  it('switches one off and keeps everything else about it', async () => {
    await press('Schedules');
    await press('Morning tests');
    expect(automations).toHaveBeenCalledWith('upsert', { ...nightly, enabled: false });
  });

  it('opens the phone link to the Wi-Fi only when asked, and shows a code to scan', async () => {
    await press('Phone');
    expect(remoteCompanion).not.toHaveBeenCalledWith('start', expect.anything());
    expect(button('Start with a public link')).toBeUndefined();
    await press('Start on this Wi-Fi');
    expect(remoteCompanion).toHaveBeenCalledWith('start', { allowLan: true });
    expect(host.querySelector('img[alt="Code to scan with your phone"]')!.getAttribute('src')).toBe(onWifi.pairingQr);
    expect(host.textContent).toContain('1 phone connected');
    await press('Stop');
    expect(remoteCompanion).toHaveBeenCalledWith('stop');
  });

  it('shows no code to scan when no phone could reach this Mac', async () => {
    remoteCompanion.mockImplementation(async () => ({ ...onWifi, lanUrl: null, pairingUrl: 'http://127.0.0.1:5#token=tok' }));
    await press('Phone');
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('This Mac is not on a network');
    expect(button('Stop')).toBeDefined();
  });

  it('says a command is done, and an agent only started', async () => {
    const run = { automationId: 'a', triggerKind: 'cron', startedAtIso: '2026-12-24T09:00:00.000Z', status: 'ok', detail: 'x' };
    automations.mockImplementation(async () => ({ automations: [], webhookBaseUrl: null, runs: [{ ...run, runId: '1', automationName: 'Command' }, { ...run, runId: '2', automationName: 'Agent', agentId: 'agent_1' }] }));
    await press('Schedules');
    expect([...host.querySelectorAll('.night-more .tag')].map((t) => t.textContent)).toEqual(['Done', 'Started']);
  });

  it('turns itself off again when a public link was asked for and none came', async () => {
    remoteCompanion.mockImplementation(async (op) => (op === 'start' ? { ...onWifi, lanUrl: null, pairingUrl: 'http://127.0.0.1:5#token=tok' } : { ...off, cloudflaredAvailable: true }));
    await press('Phone');
    await press('Start with a public link');
    expect(remoteCompanion).toHaveBeenCalledWith('start', { startTunnel: true });
    expect(remoteCompanion).toHaveBeenCalledWith('stop');
    expect(host.querySelector('img')).toBeNull();
    expect(toast).toHaveBeenCalledWith('Cloudflare did not give a link. Try again, or use this Wi-Fi.', 'error');
  });

  it('starts one when some words show up on screen, taking them literally', async () => {
    await press('Schedules');
    await type('What should it do?', 'Fix the build');
    await type('When to start', 'watch');
    await type('Words on screen', 'Build failed (1)');
    await press('Add automation');
    expect(automations).toHaveBeenCalledWith('upsert', expect.objectContaining({
      trigger: { kind: 'watch', rule: { id: 'words', pattern: 'Build failed \\(1\\)', mode: 'appeared' } },
    }));
  });
});
