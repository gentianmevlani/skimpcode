import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AutomationsManager } from '../electron/automations';
import { RemoteCompanionServer } from '../electron/remote-companion';

let stateDir = '';
const open: AutomationsManager[] = [];
const runBackgroundAgent = vi.fn(async () => ({ id: 'agent_1' }));
const manager = () => {
  const m = new AutomationsManager({ stateDir, runBackgroundAgent, runSandboxCommand: async () => ({ ok: true, output: '' }) });
  open.push(m);
  return m;
};
const hook = { name: 'Triage', trigger: { kind: 'webhook', source: 'generic', secret: '' }, action: { kind: 'background-agent', provider: 'claude', prompt: 'Look at {{title}}' } } as const;

beforeEach(() => { stateDir = mkdtempSync(join(tmpdir(), 'skimp-restart-')); runBackgroundAgent.mockClear(); });
afterEach(async () => {
  await Promise.all(open.splice(0).map((m) => m.stop()));
  rmSync(stateDir, { recursive: true, force: true });
});

it('listens as soon as there is a webhook, and at the same address after a restart', async () => {
  const first = manager();
  await first.start();
  expect(first.getWebhookBaseUrl()).toBeNull();
  const saved = await first.upsert({ ...hook, workspaceRoot: stateDir });
  const url = first.getWebhookBaseUrl();
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  await first.stop();

  const second = manager();
  await second.start();
  expect(second.getWebhookBaseUrl()).toBe(url);
  const secret = saved.trigger.kind === 'webhook' ? saved.trigger.secret : '';
  const res = await fetch(`${url}/hooks/${saved.id}`, { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: '{"title":"a bug"}' });
  expect(res.status).toBe(202);
  expect(runBackgroundAgent).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Look at a bug' }));

  await second.remove(saved.id);
  expect(second.getWebhookBaseUrl()).toBeNull();
});

it('leaves how closed-in an agent runs to Permissions unless the automation says so', async () => {
  const m = manager();
  const saved = await m.upsert({ ...hook, workspaceRoot: stateDir });
  await m.triggerManual(saved.id);
  expect(runBackgroundAgent).toHaveBeenCalledWith(expect.objectContaining({ sandboxMode: undefined, allowNetwork: undefined }));
});

it('gives the phone one link and a code to scan, and a new one when the token changes', async () => {
  const phone = new RemoteCompanionServer({ getSnapshot: () => ({}), qr: async (text) => `code:${text}` });
  expect(phone.status()).toMatchObject({ pairingUrl: null, pairingQr: null });
  try {
    const on = await phone.start();
    expect(on.pairingUrl).toBe(`${on.localUrl}#token=${on.pairingToken}`);
    expect(on.pairingQr).toBe(`code:${on.pairingUrl}`);
    phone.rotateToken();
    await vi.waitFor(() => expect(phone.status().pairingQr).toBe(`code:${phone.status().pairingUrl}`));
    expect(phone.status().pairingUrl).not.toBe(on.pairingUrl);
  } finally {
    await phone.stop();
  }
  expect(phone.status()).toMatchObject({ pairingUrl: null, pairingQr: null });
});

it('tells the phone what is going on in words, not in raw data', async () => {
  const phone = new RemoteCompanionServer({ getSnapshot: () => ({}), qr: async () => null });
  try {
    const { localUrl } = await phone.start();
    const page = await (await fetch(localUrl!)).text();
    const source = /function describeWork[\s\S]*?\n}\n/.exec(page)![0];
    const describeWork = new Function(`${source}; return describeWork;`)() as (work: unknown) => string[];
    expect(describeWork({
      activeRepoRoot: '/Users/someone/code/shop',
      agents: [{ id: 'a1', prompt: 'Fix the cart total\nand test it', status: 'running', activity: ['Read cart.ts', 'Editing cart.ts'] }, { id: 'a2', prompt: 'Update docs', status: 'failed', error: 'No login', activity: [] }],
      automations: [{ automationName: 'Morning tests', status: 'ok', detail: 'Started an agent' }],
    })).toEqual([
      'Project: shop',
      'Fix the cart total: running, Editing cart.ts',
      'Update docs: failed, No login',
      'Morning tests: Started an agent',
    ]);
    expect(describeWork({ activeRepoRoot: '/code/shop', agents: [], automations: [] })).toEqual(['Project: shop', 'Nothing is running.']);
  } finally {
    await phone.stop();
  }
});
