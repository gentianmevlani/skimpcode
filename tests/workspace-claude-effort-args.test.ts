import { expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

const { claudeEffortArgs } = await import('../electron/workspace-host-ipc');

it('builds Claude effort and settings flags', () => {
  expect(claudeEffortArgs('ultra')).toEqual(['--effort', 'ultracode', '--settings', JSON.stringify({ enableWorkflows: true })]);
  const both = claudeEffortArgs('ultra', true);
  expect(both.filter((a) => a === '--settings')).toHaveLength(1);
  expect(JSON.parse(both[both.indexOf('--settings') + 1]!)).toEqual({ enableWorkflows: true, fastMode: true });
  expect(claudeEffortArgs('high')).toEqual(['--effort', 'high']);
  expect(claudeEffortArgs(null)).toEqual([]);
  expect(claudeEffortArgs('minimal')).toEqual([]);
  const { hooks } = JSON.parse(claudeEffortArgs(null, false, 'edits', 'rules')[1]!);
  expect(hooks.PreToolUse).toEqual([{ matcher: '*', hooks: [{ type: 'command', command: 'rules', timeout: 660 }] }]);
  expect(claudeEffortArgs(null, true)).toEqual(['--settings', JSON.stringify({ fastMode: true })]);
});
