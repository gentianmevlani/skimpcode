import { expect, it, vi } from 'vitest';
import { withRepairLab } from '../electron/repair-lab';

it('only serves the studio main frame and rejects stale project requests or replies', async () => {
  const studio = { mainFrame: { url: 'file:///desktop/index.html?surface=studio' } };
  const event = { sender: studio, senderFrame: studio.mainFrame };
  let project = '/repo';
  const lab = { getState: vi.fn(), setEnabled: vi.fn(), setEnforced: vi.fn(), previewShadowRepair: vi.fn() };
  const getLab = vi.fn(async () => lab);
  const options = {
    studio: () => studio, page: '/desktop/index.html', active: () => project,
    controller: async () => ({ workspaceRoot: project, getRepairLab: getLab }),
  };
  const run = vi.fn(async () => 'ok');
  expect(await withRepairLab(event, '/repo', options, run)).toEqual('ok');
  await expect(withRepairLab({ ...event, senderFrame: { ...studio.mainFrame } }, '/repo', options, run)).rejects.toThrow();
  await expect(withRepairLab(event, '/other', options, run)).rejects.toThrow();
  studio.mainFrame.url = 'https://example.com/?surface=studio';
  await expect(withRepairLab(event, '/repo', options, run)).rejects.toThrow();
  expect(getLab).toHaveBeenCalledTimes(1);
  studio.mainFrame.url = 'file:///desktop/index.html?surface=studio';
  await expect(withRepairLab(event, '/repo', options, async () => {
    project = '/other';
    return 'private preview';
  })).rejects.toThrow();
});
