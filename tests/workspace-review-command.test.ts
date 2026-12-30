import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { runReviewCommand } from '../electron/workspace-review-command';

type Host = Parameters<typeof runReviewCommand>[3];
type Controller = Awaited<ReturnType<Host['getController']>>;
const review = { conversationId: 'thread', turnId: 'turn' };
const command = 'npm test';
const outcome = { ok: true, code: 0, output: 'No tests found', durationMs: 12 };
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// The shell, Electron and workspace host are all fakes. Only the folder identity is real.
function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'islx-review-command-'));
  roots.push(base);
  const project = join(base, 'project');
  mkdirSync(project);
  const studioPage = join(base, 'renderer', 'index.html');
  const frame = { url: pathToFileURL(studioPage).href + '?surface=studio&welcome=1', detached: false };
  const sender = { mainFrame: frame, isDestroyed: () => false };
  const event = { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  const win = { webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow;
  const run = vi.fn<Host['run']>().mockResolvedValue(outcome);
  const confirm = vi.fn<Host['confirm']>().mockResolvedValue({ response: 0 });
  const record = vi.fn<Host['approvals']['record']>().mockResolvedValue(undefined);
  const handle = vi.fn<Controller['handleBridgeCommand']>(async (request, opts) => {
    const { payload } = request as { payload: { command: string } };
    await opts!.runReviewCommand!(payload.command, project);
    return { ok: true };
  });
  const controller = { workspaceRoot: project, handleBridgeCommand: handle };
  const host: Host = {
    studioPage, getStudioWindow: () => win, getActiveRepoRoot: () => project,
    getController: async () => controller, approvals: { record }, run, confirm,
  };
  const replace = () => {
    renameSync(project, join(base, 'previous'));
    mkdirSync(project);
  };
  const send = (line = command, target: unknown = review) => runReviewCommand(event, line, target, host);
  return { frame, sender, win, run, confirm, record, handle, controller, host, project, replace, send };
}

it('shows the complete command and canonical folder once, then records only the shell outcome', async () => {
  const { send, win, project, confirm, record, handle, run } = fixture();
  const line = command + ' ' + 'a'.repeat(525);
  const result = await send(line);
  expect(confirm).toHaveBeenCalledTimes(1);
  const [parent, options] = confirm.mock.calls[0]!;
  expect(parent).toBe(win);
  expect(options).toMatchObject({ defaultId: 1, cancelId: 1, buttons: ['Run once', 'Cancel'] });
  expect(options.detail).toContain(realpathSync.native(project));
  expect(options.detail).toContain(line);
  expect(options.detail).toContain('Exit status alone cannot verify tests.');
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ decision: 'allowed', by: 'user' }));
  expect(handle.mock.calls[0]?.[0]).toEqual({ type: 'workspace.recordTurnReceipt', payload: { ...review, command: line } });
  expect(run).toHaveBeenCalledWith(line, realpathSync.native(project));
  expect(result).toEqual({ ...outcome, recorded: true });
});

it.each([1, -1])('denies any response other than an explicit Run once (%s)', async response => {
  const { send, confirm, record, handle, run } = fixture();
  confirm.mockResolvedValueOnce({ response });
  expect(await send()).toMatchObject({ ok: false, code: null, output: '', error: 'Review command cancelled.' });
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ decision: 'denied' }));
  expect(handle).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it('binds the exact process result while redacting the log, persisted previews and renderer response', async () => {
  const { send, confirm, record, handle, project, run } = fixture();
  const line = 'npm test --token=private-argument';
  const result = { ...outcome, ok: false, code: 1, output: 'API_KEY=private-output', error: 'password=private-error' };
  run.mockResolvedValueOnce(result);
  handle.mockImplementationOnce(async (_request, opts) => {
    expect(await opts!.runReviewCommand!(line, project)).toEqual(result);
    expect(opts!.redactReviewText!(line)).toBe('npm test --token=[REDACTED]');
    expect(opts!.redactReviewText!(result.output)).toBe('API_KEY=[REDACTED]');
    return { ok: true };
  });
  expect(await send(line)).toEqual({ ...result, output: 'API_KEY=[REDACTED]', error: 'password=[REDACTED]', recorded: true });
  expect(confirm.mock.calls[0]![1].detail).toContain(line);
  expect(record.mock.calls[0]![0].summary).not.toContain('private-argument');
});

it('rejects forged results, hidden control characters, subframes and non-studio pages before asking', async () => {
  const { send, confirm, frame, sender, run } = fixture();
  expect((await send(command, { ...review, output: 'fake', code: 0 })).ok).toBe(false);
  expect((await send('npm test\nsecond')).ok).toBe(false);
  expect((await send('npm test \u202Ehidden')).ok).toBe(false);
  sender.mainFrame = { ...frame };
  expect((await send()).ok).toBe(false);
  sender.mainFrame = frame;
  frame.url = 'file:///somewhere/else/index.html?surface=studio';
  expect((await send()).ok).toBe(false);
  expect(confirm).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it.each(['window', 'frame', 'project', 'directory'] as const)('refuses a changed %s after approval', async change => {
  const { send, confirm, handle, run, host, frame, replace } = fixture();
  confirm.mockImplementationOnce(async () => {
    if (change === 'window') host.getStudioWindow = () => null;
    if (change === 'frame') frame.detached = true;
    if (change === 'project') host.getActiveRepoRoot = () => 'changed';
    if (change === 'directory') replace();
    return { response: 0 };
  });
  expect((await send()).ok).toBe(false);
  expect(handle).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it.each(['command', 'cwd', 'controller', 'directory'] as const)('rechecks the %s immediately before spawn', async change => {
  const { send, handle, controller, project, replace, run } = fixture();
  handle.mockImplementationOnce(async (_request, opts) => {
    if (change === 'directory') replace();
    if (change === 'controller') controller.workspaceRoot = 'changed';
    await opts!.runReviewCommand!(change === 'command' ? 'different' : command, change === 'cwd' ? 'other' : project);
    return { ok: true };
  });
  expect((await send()).ok).toBe(false);
  expect(run).not.toHaveBeenCalled();
});

it('consumes the approval once and preserves a failed process result', async () => {
  const { send, handle, project, run } = fixture();
  const failure = { ...outcome, ok: false, code: 1, output: 'failed' };
  run.mockResolvedValueOnce(failure);
  handle.mockImplementationOnce(async (_request, opts) => {
    expect(await opts!.runReviewCommand!(command, project)).toEqual(failure);
    await expect(opts!.runReviewCommand!(command, project)).rejects.toThrow();
    return { ok: true };
  });
  expect(await send()).toEqual({ ...failure, recorded: true });
  expect(run).toHaveBeenCalledTimes(1);
});

it('expires an unused approval when the host declines a review', async () => {
  const { send, handle, project, run } = fixture();
  handle.mockResolvedValueOnce({ ok: false, reason: 'private host details' });
  const rejected = await send();
  expect(rejected.ok).toBe(false);
  expect(rejected.error).not.toContain('private');
  const options = handle.mock.calls[0]![1]!;
  await expect(options.runReviewCommand!(command, project)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});

it('does not report a receipt if the project changes while the command runs', async () => {
  const { send, run, replace } = fixture();
  run.mockImplementationOnce(async () => {
    replace();
    return outcome;
  });
  expect(await send()).toMatchObject({ ok: false, code: null, output: '', error: expect.stringContaining('command started') });
  expect(run).toHaveBeenCalledTimes(1);
});

it.each(['--token private-argument', '--password "two private-argument words"', '--api-key=private-argument'])(
  'hides shell credentials in logs and review text for %s',
  async flag => {
    const { send, confirm, record, handle, project, run } = fixture();
    const line = 'check ' + flag;
    run.mockResolvedValueOnce({ ...outcome, output: line });
    handle.mockImplementationOnce(async (_request, opts) => {
      await opts!.runReviewCommand!(line, project);
      expect(opts!.redactReviewText!(line)).not.toContain('private-argument');
      return { ok: true };
    });
    const result = await send(line);
    expect(result.recorded).toBe(true);
    expect(result.output).not.toContain('private-argument');
    expect(record.mock.calls[0]![0].summary).not.toContain('private-argument');
    expect(confirm.mock.calls[0]![1].detail).toContain(line);
  },
);
