// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import { AbilitiesPanel } from '../src/workspace-product/v4/abilities';
import { WorkPage } from '../src/workspace-product/v4/work';
import { CommandPalette, type V4Modal } from '../src/workspace-product/v4/modals';
import type { V4Ctx } from '../src/workspace-product/v4/model';

const review = {
  title: 'Double cents', path: 'src/cents.ts', contractPath: 'src/cents.islx.json', capabilityId: 'workspace.double',
  symbol: 'doubleCents',
  params: ['x'], expression: 'x * 2', preconditions: ['input.x >= 0'], postconditions: ['result.value == input.x * 2'],
  examples: [{ args: [2], expected: 4 }, { args: [7], expected: 14 }], reviewHash: 'a'.repeat(64),
};
const item = { ...review, active: true, expiresAtMs: Date.now() + 86_400_000 };
const cap = { ...item, permissionScope: 'pure', typedInputs: [{ name: 'x', sort: 'Int', required: true }] };
const receipt = { receiptId: 'receipt-local', coreSha256: 'c'.repeat(64) };
const edit = { path: review.path, title: review.title, contractPath: review.contractPath };
const repair = {
  ...edit, capabilityId: item.capabilityId, conversationId: 'conv_main', source: 'HEAD',
  beforeExpression: 'x * 3', afterExpression: 'x * 2', failed: 2, tests: 3, reviewHash: 'e'.repeat(64),
};
const repaired = { ok: true, capabilityId: item.capabilityId, restored: true, checkpointId: 'checkpoint-17' };
const fee = { ...item, capabilityId: 'workspace.fee', title: 'Add fee', path: 'src/fee.ts', symbol: 'addFee' };
const pair = {
  proposalId: 'confirmed-pair', capabilityId: 'workspace.learned_pair', title: 'Double cents then Add fee',
  parts: [item.capabilityId, fee.capabilityId],
  preconditions: ['input.x >= 2', 'input.x <= 7'], postconditions: ['result.value == input.x * 2 + 5'],
  examples: [{ args: [2], expected: 9 }, { args: [3], expected: 11 }, { args: [7], expected: 19 }],
  reviewHash: 'b'.repeat(64),
};
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
  Reflect.deleteProperty(window, 'islxWorkspace');
  vi.unstubAllGlobals();
});

async function fixture(initiallySaved = false, mode: 'edit' | 'pair' | 'none' = 'none', library?: readonly unknown[]) {
  let active = mode === 'pair';
  let saved = initiallySaved;
  let verified = true;
  let combined = false;
  let suggestions: unknown = { edits: mode === 'edit' ? [edit] : [], combinations: mode === 'pair' ? [pair] : [] };
  let saveId = pair.capabilityId;
  let project: { repoPath: string } | undefined;
  let turns: unknown[] = [];
  let reviewData: unknown = { ...review, source: 'private data' };
  let repairData: unknown = { ...repair, unrelatedSource: 'private file contents' };
  let repairResult = repaired;
  let chat: Record<string, unknown> = {};
  const invoke = vi.fn(async ({ type, payload, requestId }) => {
    const items = [
      ...(saved ? [{ ...item, active }] : []),
      ...(mode === 'pair' ? [fee] : []),
      ...(combined ? [{ ...item, ...pair, path: null, symbol: undefined }] : []),
    ];
    if (type === 'workspace.getSnapshot') return { snapshot: {
      project, capabilities: items.filter((i) => i.active).map((i) => ({ ...cap, ...i })),
      conversations: [{ conversationId: 'conv_main', turns, ...chat }],
    } };
    if (type === 'workspace.reviewFunctionRepair') return { ok: true, review: await repairData };
    if (type === 'workspace.applyFunctionRepair') {
      active = repairResult.restored;
      return repairResult;
    }
    if (type === 'workspace.reviewFunction') return { ok: true, review: reviewData };
    if (type === 'workspace.listSavedFunctions') return { ok: true, items: library ?? items };
    if (type === 'workspace.listFunctionSuggestions') return { ok: true, ...suggestions as object };
    if (type === 'workspace.saveCombination') {
      combined = true;
      suggestions = { edits: [], combinations: [] };
      return { ok: true, capabilityId: saveId };
    }
    if (type === 'workspace.saveFunction') {
      if (payload.reviewHash !== review.reviewHash) return { ok: false, reason: 'Source changed' };
      suggestions = { edits: [], combinations: [] };
      saved = active = true;
      return { ok: true, capabilityId: review.capabilityId };
    }
    if (type === 'workspace.reverifyFunction') active = true;
    if (type === 'workspace.forgetFunction') saved = active = false;
    if (type === 'workspace.sendMessage') {
      const turn = {
        requestId, lifecycleState: 'COMPLETED', status: 'EXECUTED', executionPath: 'VERIFIED_DIRECT', routeTier: 'zero_token_wasm',
        assuranceClass: 'BOUNDED_VERIFICATION', capabilityId: payload.capabilityId ?? review.capabilityId, receipt, receiptVerified: verified,
        capital: { kind: 'reused_verified_capability' }, tokensUsed: 0, output: { result: payload.inputs.x * 2 + (combined ? 5 : 0) },
      };
      return { ok: true, snapshot: { conversations: [{ conversationId: 'conv_main', turns: [turn] }] } };
    }
    return { ok: true };
  });
  Object.defineProperty(window, 'islxWorkspace', { value: { schema: 'islx.workspace-bridge/v1', invoke, onEvent: () => () => {} }, configurable: true });
  const client = new WorkspaceHostClient();
  cleanup.push(() => client.dispose());
  await client.ensureInitialized();
  return {
    client,
    calls: (name: string) => invoke.mock.calls.filter(([req]) => req.type === 'workspace.' + name).map(([req]) => req.payload),
    changeReview: (value: unknown) => { reviewData = value; },
    changeRepair: (value: unknown) => { repairData = value; },
    changeRepairResult: (value: typeof repaired) => { repairResult = value; },
    changeChat: (value: Record<string, unknown>) => { chat = value; },
    changeSuggestions: (value: unknown) => { suggestions = value; },
    changeProject: (repoPath: string) => { project = { repoPath }; },
    changeTurns: (next: unknown[]) => { turns = next; },
    changeId: (id: string) => { saveId = id; },
    unverify: () => { verified = false; },
  };
}

async function panel(saved = false, mode: 'edit' | 'pair' | 'none' = 'none', library?: readonly unknown[]) {
  const f = await fixture(saved, mode, library);
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const render = async () => {
    const ctx = { client: f.client, snap: f.client.getSnapshot(), toast: vi.fn() } as unknown as V4Ctx;
    await act(async () => root.render(createElement(AbilitiesPanel, { ctx })));
  };
  await render();
  const click = async (label: string) => {
    const button = [...host.querySelectorAll('button')].find((el) => el.textContent?.trim() === label || el.querySelector('b')?.textContent === label);
    expect(button, 'Missing ' + label).toBeTruthy();
    await act(async () => button!.click());
  };
  const enter = async (placeholder: string, value: string) => {
    const field = host.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  await click('Saved');
  return { ...f, click, enter, host, render, dispose: async () => {
    await act(async () => root.unmount());
    host.remove();
  } };
}

it('requires an explicit review, sends only its binding, validates integers and displays the signed execution', async () => {
  const { host, click, enter, calls, unverify, dispose } = await panel();
  try {
    expect(host.querySelector('[data-testid="saved-owned-empty"]')?.textContent).toContain('0 model tokens');
    await enter('Double cents', review.title);
    await enter('src/cents.ts', review.path);
    await click('Review function');
    expect(host.textContent).toContain('result.value == input.x * 2');
    expect(host.textContent).toContain('x=7 → 14');
    expect(host.textContent).toContain('Chat after saving');
    expect(host.textContent).toContain('/local doubleCents(<x>)');
    expect(host.textContent).toContain('What is Double cents for <x>?');
    expect(host.textContent).toContain('keeps the request on this device');
    expect(host.textContent).not.toContain('private data');
    expect(calls('saveFunction')).toEqual([]);
    await click('Save function');
    expect(host.textContent).toContain('Use in chat');
    expect(host.textContent).toContain('/local doubleCents(<x>)');
    expect(host.textContent).toContain('What is Double cents for <x>?');
    expect(calls('saveFunction')).toEqual([{ title: review.title, path: review.path, reviewHash: review.reviewHash }]);
    for (const value of ['1.5', '9007199254740993', '1e4']) {
      await enter('Integer', value);
      await click('Test run');
      expect(host.querySelector('[role=alert]')?.textContent).toContain('safe integer');
    }
    expect(calls('sendMessage')).toEqual([]);
    await enter('Integer', '31');
    await click('Test run');
    expect(calls('sendMessage')).toMatchObject([{ inputs: { x: 31 }, expectedCapabilityId: review.capabilityId }]);
    expect(host.textContent).toContain('62');
    expect(host.textContent).toContain(receipt.receiptId);
    unverify();
    await click('Test run');
    expect(host.textContent).not.toContain(receipt.receiptId);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('did not confirm');
  } finally { await dispose(); }
});

it('opens the most recently used active function and keeps explicit selections for new runs', async () => {
  const library = [
    { ...item, recentUse: { verifiedCalls: 5, distinctInputs: 4, rank: 1 } },
    { ...fee, recentUse: { verifiedCalls: 2, distinctInputs: 1, rank: 0, input: 'private input' } },
  ];
  const { host, client, calls, enter, click, dispose } = await panel(true, 'pair', library);
  try {
    const raw = await client.listSavedFunctions();
    expect(raw.map(f => f.title)).toEqual([item.title, fee.title]);
    expect(raw[1].recentUse).toEqual({ verifiedCalls: 2, distinctInputs: 1, rank: 0 });
    expect([...host.querySelectorAll('.ab-list .ab-state')].map(s => s.closest('button')?.querySelector('b')?.textContent))
      .toEqual([fee.title, item.title]);
    expect(host.querySelector('[data-testid="saved-owned-summary"]')?.textContent)
      .toContain('2 active proven functions · 0 model tokens across every provider');
    expect(host.querySelector('[data-testid="saved-proven-badge"]')?.textContent)
      .toContain('Formally proven · Wasm');
    expect(host.querySelector('.ab-detail h3')?.textContent).toBe(fee.title);
    expect(host.querySelector('.ab-detail')?.textContent).toContain('2 verified local runs');
    expect(host.querySelector('.ab-detail')?.textContent).toContain('1 distinct input set in this chat');
    expect(host.textContent).not.toContain('private input');
    expect(host.querySelector<HTMLInputElement>('input[placeholder=Integer]')?.value).toBe('');
    expect(calls('sendMessage')).toEqual([]);
    await click(item.title);
    expect(host.querySelector('.ab-detail')?.textContent).toContain('4 distinct input sets in this chat');
    await enter('Integer', '31');
    await click('Test run');
    expect(calls('sendMessage')).toMatchObject([{ expectedCapabilityId: item.capabilityId, inputs: { x: 31 } }]);
    expect(host.querySelector('.ab-detail h3')?.textContent).toBe(item.title);
    expect(host.textContent).toContain(receipt.receiptId);
  } finally { await dispose(); }
});

it('ignores stale use evidence and clears recent counts on a new chat session', async () => {
  const recentUse = { verifiedCalls: 1, distinctInputs: 1, rank: 0 };
  const entries = [
    item, { ...fee, active: false, recentUse },
    { ...fee, capabilityId: 'workspace.expired', title: 'Expired fee', expiresAtMs: 1, recentUse: { ...recentUse, rank: 1 } },
    { ...item, capabilityId: 'workspace.new', title: 'New charge', recentUse: { ...recentUse, rank: 2 } },
  ];
  const { host, click, calls, client, changeChat, render, dispose } = await panel(true, 'none', entries);
  try {
    expect(host.querySelector('.ab-detail h3')?.textContent).toBe('New charge');
    expect(host.querySelector('.ab-detail')?.textContent).toContain('1 verified local run');
    for (const name of ['Add fee', 'Expired fee']) {
      await click(name);
      expect(host.querySelector('.ab-detail')?.textContent).not.toMatch(/verified local run|Test run/);
    }
    await click('New charge');
    entries.splice(0, entries.length, item, fee);
    changeChat({ sessionId: 'another-session' });
    await client.refreshFromBridge();
    await render();
    expect(host.textContent).not.toMatch(/verified local run|New charge/);
    expect(host.querySelector('.ab-detail h3')?.textContent).toBe(item.title);
    expect(calls('sendMessage')).toEqual([]);
  } finally { await dispose(); }
});

it('rejects invalid recent use counts or ranks from the bridge', async () => {
  const entries: unknown[] = [];
  const { client } = await fixture(true, 'none', entries);
  for (const invalid of [
    { verifiedCalls: 0 }, { verifiedCalls: 257 }, { verifiedCalls: 2.5 },
    { distinctInputs: 0 }, { distinctInputs: 3 }, { distinctInputs: '1' },
    { rank: -1 }, { rank: 256 }, { rank: 0.1 }, { rank: undefined },
  ]) {
    entries[0] = { ...item, recentUse: { verifiedCalls: 2, distinctInputs: 1, rank: 0, ...invalid } };
    await expect(client.listSavedFunctions()).rejects.toThrow('invalid list');
  }
});

it('prefills a verified edit and leaves both review and saving to the user', async () => {
  const { host, click, calls, dispose } = await panel(false, 'edit');
  try {
    expect(host.textContent).toContain('Suggested for review (1)');
    await click(edit.title);
    expect(host.querySelector<HTMLInputElement>('input[placeholder="Double cents"]')!.value).toBe(edit.title);
    expect(host.querySelector<HTMLInputElement>('input[placeholder="src/cents.ts"]')!.value).toBe(edit.path);
    expect(host.textContent).toContain(edit.contractPath);
    expect(calls('reviewFunction')).toHaveLength(0);
    await click('Review function');
    expect(calls('reviewFunction')).toEqual([{ path: edit.path, title: edit.title }]);
    expect(calls('saveFunction')).toHaveLength(0);
    await click('Save function');
    expect(calls('saveFunction')).toHaveLength(1);
    expect(calls('sendMessage')).toHaveLength(0);
    expect(host.textContent).not.toContain('Suggested for review');
    expect(host.textContent).toContain('Test run');
  } finally { await dispose(); }
});

it('distinguishes observed examples from proof, verifies only the reviewed pair, and runs the new ID', async () => {
  const { host, click, calls, enter, changeSuggestions, dispose } = await panel(true, 'pair');
  try {
    changeSuggestions({ edits: [], combinations: [] });
    await enter('Integer', '5');
    await click('Test run');
    expect(host.textContent).not.toContain('Suggested for review');
    changeSuggestions({ edits: [], combinations: [{ ...pair, private: 'never show this' }] });
    await click('Test run');
    expect(host.textContent).toContain('Suggested for review (1)');
    await click(pair.title);
    const details = host.querySelector('.ab-detail')!;
    for (const label of [item.title, fee.title, ...pair.parts, ...pair.preconditions, ...pair.postconditions, 'Observed examples (3)', 'x=3 → 11']) {
      expect(details.textContent).toContain(label);
    }
    expect(details.textContent).not.toMatch(/independent|never show this|Verified run/i);
    expect(details.textContent).toContain('/local addFee(doubleCents(<x>))');
    expect(details.textContent).toContain('What is Double cents then Add fee for <x>?');
    expect(calls('saveCombination')).toEqual([]);
    await click('Verify and save');
    expect(host.textContent).toContain('/local addFee(doubleCents(<x>))');
    expect(host.textContent).toContain('What is Double cents then Add fee for <x>?');
    expect(calls('saveCombination')).toEqual([{ proposalId: pair.proposalId, reviewHash: pair.reviewHash }]);
    expect(host.textContent).not.toContain('Suggested for review');
    expect(host.textContent).toContain('Test run');
    await enter('Integer', '6');
    await click('Test run');
    expect(calls('sendMessage').at(-1)).toMatchObject({ expectedCapabilityId: pair.capabilityId, inputs: { x: 6 } });
    expect(host.textContent).toContain('17');
    expect(host.textContent).toContain(receipt.receiptId);
  } finally { await dispose(); }
});

it('blocks stale combination reviews and clears the old view when the project changes', async () => {
  const { client, host, click, changeSuggestions, changeProject, render, calls, dispose } = await panel(true, 'pair');
  try {
    await click(pair.title);
    changeSuggestions({ edits: [], combinations: [{ ...pair, reviewHash: '0'.repeat(64) }] });
    await click('Verify and save');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('suggestion changed');
    changeSuggestions({ edits: [], combinations: [] });
    changeProject('/another/project');
    await client.refreshFromBridge();
    await click('Verify and save');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('project or conversation changed');
    expect(calls('saveCombination')).toEqual([]);
    await render();
    expect(host.textContent).not.toContain(pair.title);
    expect(host.textContent).not.toContain('Observed examples');
    expect(calls('sendMessage')).toHaveLength(0);
  } finally { await dispose(); }
});

it('rejects malformed suggestions, mismatched material and unconfirmed combination IDs', async () => {
  const { client, changeSuggestions, changeId, calls } = await fixture(true, 'pair');
  const { combinations: [shown] } = await client.listFunctionSuggestions();
  for (const invalid of [
    { parts: [fee.capabilityId, fee.capabilityId] }, { examples: pair.examples.slice(0, 2) },
    { examples: [...pair.examples, pair.examples[0]] }, { examples: [...pair.examples, { args: [4], expected: 0.5 }] },
    { postconditions: [] }, { reviewHash: 'bad' },
  ]) {
    changeSuggestions({ edits: [], combinations: [{ ...pair, ...invalid }] });
    await expect(client.listFunctionSuggestions()).rejects.toThrow('invalid function suggestions');
  }
  changeSuggestions({ edits: [edit, edit], combinations: [] });
  await expect(client.listFunctionSuggestions()).rejects.toThrow();
  changeSuggestions({ edits: [], combinations: [pair] });
  await expect(client.saveCombination({ ...shown, title: 'Substitution' })).rejects.toThrow('suggestion changed');
  expect(calls('saveCombination')).toHaveLength(0);
  changeId('workspace.other');
  await expect(client.saveCombination(shown)).rejects.toThrow('did not confirm');
});

it('keeps signed results available without stale controls if suggestions cannot be read', async () => {
  const { host, click, enter, changeSuggestions, dispose } = await panel(true, 'pair');
  try {
    expect(host.textContent).toContain('Suggested for review (1)');
    changeSuggestions({ edits: [], combinations: [{ ...pair, reviewHash: null }] });
    await enter('Integer', '7');
    await click('Test run');
    expect(host.textContent).toContain(receipt.receiptId);
    expect(host.textContent).not.toContain(pair.title);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Suggestions are unavailable');
  } finally { await dispose(); }
});

async function transcript(mode: 'edit' | 'pair') {
  const f = await fixture(mode === 'pair', mode);
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const modal = vi.fn<(value: V4Modal | null) => void>();
  const turn = {
    turnId: 'current', requestId: 'current', status: 'EXECUTED', receiptVerified: true,
    receipt, completedAt: '2026-12-11', prompt: 'Test', assistantText: 'Finished',
    functionSuggestion: mode === 'pair' ? 'combination' : 'edit',
    functionSuggestionRef: mode === 'pair' ? pair.proposalId : edit.path,
  };
  const render = async (dialog?: V4Modal) => {
    const ctx = { client: f.client, snap: f.client.getSnapshot(), modal, toast: vi.fn() } as unknown as V4Ctx;
    await act(async () => root.render(createElement(React.Fragment, {},
      createElement(WorkPage, { ctx, modeRequest: null, visible: true, fileRequest: null, composerDraft: null }),
      dialog ? createElement(CommandPalette, { ctx, modal: dialog }) : null,
    )));
  };
  f.changeTurns([{ ...turn, requestId: 'old', turnId: 'old' }, turn]);
  await f.client.refreshFromBridge();
  cleanup.push(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  await render();
  const links = () => [...host.querySelectorAll('button')].filter((el) => el.textContent === 'Review in Saved');
  return { ...f, host, modal, render, links, turn };
}

it('shows repair history only from completed, verified receipts', async () => {
  const f = await transcript('edit');
  const learned = { status: 'promoted', tests: 3, failedBefore: 2 };
  const reused = { status: 'reproduced', tests: 4, lesson: 'learned-123456789abc', sourceReceipt: 'original' };
  const display = async (proof: unknown, receiptVerified = true) => {
    f.changeTurns([{ ...f.turn, repairLesson: learned, receiptVerified, receipt: { ...receipt, core: { repairLesson: proof } } }]);
    await f.client.refreshFromBridge();
    await f.render();
    return f.host.querySelector('.turn-receipt')?.textContent ?? '';
  };
  expect(await display(learned)).toContain('SkimpCode verified 3 examples · 2 failed before repair');
  expect(await display(reused)).toContain('Repair reused');
  expect(await display({ ...reused, status: 'suggested' })).toContain('Repair suggested');
  expect(await display(learned, false)).not.toContain('Repair learned');
  expect(await display({ ...learned, tests: 1 })).not.toContain('Repair learned');
  expect(await display(undefined)).not.toContain('Repair learned');
});

it.each(['edit', 'pair'] as const)('opens the current %s in Saved from the last qualifying transcript turn', async mode => {
  const { host, calls, modal, render, links } = await transcript(mode);
  expect(links()).toHaveLength(1);
  expect(calls('listFunctionSuggestions')).toHaveLength(1);
  await render();
  expect(calls('listFunctionSuggestions')).toHaveLength(1);
  await act(async () => links()[0].click());
  expect(calls('listFunctionSuggestions')).toHaveLength(2);
  expect(modal).toHaveBeenCalledOnce();
  await render(modal.mock.calls[0][0]!);
  const panel = host.querySelector('[role="tabpanel"][aria-label="Saved functions"]')!;
  expect(panel.querySelector('.ab-row.active b')?.textContent).toBe(mode === 'edit' ? edit.title : pair.title);
  expect(panel.textContent).toContain(mode === 'edit' ? 'Review function' : 'Verify and save');
  expect(calls('sendMessage')).toEqual([]);
  expect(calls('saveCombination')).toEqual([]);
  expect(calls('saveFunction')).toEqual([]);
  const click = async (label: string) => {
    const button = [...panel.querySelectorAll('button')].find((node) => node.textContent === label)!;
    await act(async () => button.click());
  };
  if (mode === 'pair') await click('Verify and save');
  else {
    await click('Review function');
    await click('Save function');
  }
  await render();
  expect(links()).toHaveLength(0);
  expect(calls('sendMessage')).toEqual([]);
});

it('suppresses unsigned, resolved and stale transcript suggestions without opening a different review', async () => {
  const { links, changeSuggestions, changeTurns, turn, modal, client, render, calls } = await transcript('edit');
  changeSuggestions({ edits: [{ ...edit, path: 'src/another.ts' }], combinations: [] });
  await act(async () => links()[0].click());
  expect(modal).not.toHaveBeenCalled();
  expect(links()).toHaveLength(0);
  changeTurns([{ ...turn, receiptVerified: false }]);
  await client.refreshFromBridge();
  await render();
  expect(links()).toHaveLength(0);
  expect(calls('listFunctionSuggestions')).toHaveLength(2);
});

it('shows a local repair preview, supports cancellation, then applies only the confirmed binding', async () => {
  const { host, click, calls, dispose } = await panel(true);
  try {
    expect(calls('reviewFunctionRepair')).toEqual([]);
    await click('Preview repair');
    const preview = host.querySelector('[aria-label="Review repair"]')!;
    for (const field of ['2 of 3', repair.beforeExpression, repair.afterExpression, repair.path, 'HEAD']) {
      expect(preview.textContent).toContain(field);
    }
    expect(preview.textContent).not.toContain('private file contents');
    expect(preview.textContent).toContain('Your next commit will use the staged version unless you update it.');
    expect(host.textContent).not.toContain('Forget function');
    await click('Cancel');
    expect(host.textContent).not.toContain(repair.beforeExpression);
    expect(calls('applyFunctionRepair')).toEqual([]);
    await click('Preview repair');
    await click('Apply repair');
    expect(calls('reviewFunctionRepair')).toEqual(Array(3).fill({ capabilityId: item.capabilityId }));
    expect(calls('applyFunctionRepair')).toEqual([{ capabilityId: item.capabilityId, reviewHash: repair.reviewHash }]);
    expect(host.textContent).toContain('Test run');
    expect(host.textContent).not.toContain('Preview repair');
    expect(host.textContent).toContain('checkpoint-17');
    expect(calls('sendMessage')).toEqual([]);
  } finally { await dispose(); }
});

it('shows changed behavior separately from passing examples and keeps prior call values out of the review', async () => {
  const { client, host, click, calls, changeRepair, dispose } = await panel(true);
  try {
    changeRepair({ ...repair, failed: 0, observed: { tests: 4, failed: 1, args: [784321], expected: 1568642 } });
    const shown = await client.reviewFunctionRepair(item.capabilityId);
    expect(shown.observed).toEqual({ tests: 4, failed: 1 });
    expect(Object.isFrozen(shown.observed)).toBe(true);
    await click('Preview repair');
    const preview = host.querySelector('[aria-label="Review repair"]')!;
    expect(preview.textContent).toContain('passed all 3 independent examples');
    expect(preview.textContent).toContain('1 of 4 previously verified calls in this chat');
    expect(preview.textContent).toContain('intentional');
    expect(preview.textContent).not.toMatch(/failed|784321|1568642/);
    await click('Apply repair');
    expect(calls('applyFunctionRepair')).toEqual([{ capabilityId: item.capabilityId, reviewHash: repair.reviewHash }]);
  } finally { await dispose(); }
});

it('requires renewed confirmation when previously verified call counts change', async () => {
  const { host, click, calls, changeRepair, dispose } = await panel(true);
  try {
    changeRepair({ ...repair, observed: { tests: 1, failed: 0 } });
    await click('Preview repair');
    const preview = host.querySelector('[aria-label="Review repair"]')!;
    expect(preview.textContent).toContain('failed 2 of 3 independent examples');
    expect(preview.textContent).toContain('matched the previously verified call in this chat');
    changeRepair({ ...repair, observed: { tests: 1, failed: 1 } });
    await click('Apply repair');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('changed');
    expect(calls('applyFunctionRepair')).toEqual([]);
  } finally { await dispose(); }
});

it('distinguishes file repair from verification and rejects a substituted preview before writing', async () => {
  const { host, click, calls, changeRepair, changeRepairResult, dispose } = await panel(true);
  try {
    await click('Preview repair');
    changeRepair({ ...repair, beforeExpression: 'x * 4' });
    await click('Apply repair');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('changed');
    expect(calls('applyFunctionRepair')).toEqual([]);
    expect(host.textContent).not.toContain('Apply repair');
    changeRepair({ ...repair, source: 'index' });
    changeRepairResult({ ...repaired, restored: false });
    await click('Preview repair');
    expect(host.textContent).toContain('index');
    expect(host.textContent).not.toContain('The staged version differs');
    await click('Apply repair');
    expect(host.textContent).toContain('File repaired');
    expect(host.textContent).toContain('Verify again');
    expect(host.textContent).not.toContain('Test run');
    expect(calls('applyFunctionRepair')).toHaveLength(1);
  } finally { await dispose(); }
});

it('refuses malformed repair evidence, missing checkpoints, copied reviews and switched chats', async () => {
  const { client, calls, changeRepair, changeRepairResult, changeChat } = await fixture(true);
  const preview = () => client.reviewFunctionRepair(item.capabilityId);
  for (const change of [
    { title: 'Different' }, { path: 'other.ts' }, { capabilityId: fee.capabilityId }, { conversationId: 'wrong' },
    { beforeExpression: repair.afterExpression }, { afterExpression: '' }, { failed: 0 }, { failed: 4 },
    { failed: 0, observed: { tests: 4, failed: 0 } }, { failed: -1, observed: { tests: 1, failed: 1 } },
    { observed: { tests: 0, failed: 0 } }, { observed: { tests: 17, failed: 1 } }, { observed: { tests: 1, failed: 2 } },
    { observed: { tests: 2, failed: -1 } }, { observed: { tests: 2, failed: 0.5 } }, { observed: { tests: 2 } },
    { beforeExpression: 'x + 2\nreturn 5' }, { afterExpression: 'x \u202e+ 1' }, { afterExpression: 'x'.repeat(1001) },
    { tests: 1, failed: 1 }, { failed: 1.5 }, { source: 'remote' }, { reviewHash: 'missing' },
  ]) {
    changeRepair({ ...repair, ...change });
    await expect(preview()).rejects.toThrow();
  }
  changeRepair({ ...repair, extra: 'private' });
  const shown = await preview();
  expect(Object.isFrozen(shown)).toBe(true);
  expect(shown).not.toHaveProperty('extra');
  await expect(client.applyFunctionRepair({ ...shown, path: 'other.ts' })).rejects.toThrow();
  changeChat({ conversationId: 'other' });
  await client.refreshFromBridge();
  await expect(client.applyFunctionRepair(shown)).rejects.toThrow();
  expect(calls('applyFunctionRepair')).toEqual([]);
  changeChat({});
  await client.refreshFromBridge();
  changeRepairResult({ ...repaired, checkpointId: '' });
  await expect(client.applyFunctionRepair(await preview())).rejects.toThrow('confirm');
});

it('discards a delayed review on project switch and hides controls on archived chats', async () => {
  const { client, changeProject, changeRepair, changeChat, host, render, calls, dispose } = await panel(true);
  try {
    let resolve!: (review: unknown) => void;
    changeRepair(new Promise(r => { resolve = r; }));
    const pending = client.reviewFunctionRepair(item.capabilityId);
    await vi.waitFor(() => expect(calls('reviewFunctionRepair')).toHaveLength(1));
    changeProject('/different');
    await client.refreshFromBridge();
    resolve(repair);
    await expect(pending).rejects.toThrow();
    changeChat({ archivedAt: new Date().toISOString() });
    await client.refreshFromBridge();
    await render();
    expect(host.textContent).not.toContain('Preview repair');
    expect(calls('applyFunctionRepair')).toEqual([]);
  } finally { await dispose(); }
});

it('never renews an expired repair review and hides repair controls outside Flow', async () => {
  const { host, calls, client, render, dispose } = await panel(true);
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const shown = await client.reviewFunctionRepair(item.capabilityId);
    clock.mockReturnValue(now + 5 * 60_000);
    await expect(client.applyFunctionRepair(shown)).rejects.toThrow();
    expect(calls('reviewFunctionRepair')).toHaveLength(1);
    await client.setFlowPolicy('strict');
    await render();
    expect(host.textContent).not.toContain('Preview repair');
    await expect(client.reviewFunctionRepair(item.capabilityId)).rejects.toThrow();
    expect(calls('applyFunctionRepair')).toEqual([]);
  } finally {
    clock.mockRestore();
    await dispose();
  }
});

it('allows a single repair confirmation and discards a late recheck on session switch', async () => {
  const { client, calls, changeRepair, changeChat } = await fixture(true);
  const shown = await client.reviewFunctionRepair(item.capabilityId);
  let resolve!: (review: unknown) => void;
  changeRepair(new Promise(r => { resolve = r; }));
  const pending = client.applyFunctionRepair(shown);
  await expect(client.applyFunctionRepair(shown)).rejects.toThrow();
  await vi.waitFor(() => expect(calls('reviewFunctionRepair')).toHaveLength(2));
  changeChat({ sessionId: 'new-session' });
  await client.refreshFromBridge();
  resolve(repair);
  await expect(pending).rejects.toThrow('changed');
  expect(calls('applyFunctionRepair')).toEqual([]);
});

it('withholds repair controls for expired approvals, combinations and active functions', async () => {
  const inactive = { ...item, active: false };
  const { host, click, calls, dispose } = await panel(true, 'none', [
    { ...inactive, expiresAtMs: 1 }, { ...inactive, ...pair, path: null }, fee,
  ]);
  try {
    for (const entry of [inactive, pair, fee]) {
      await click(entry.title);
      expect(host.textContent).not.toContain('Preview repair');
    }
    expect(calls('reviewFunctionRepair')).toEqual([]);
  } finally { await dispose(); }
});

it('requires re-verification after restart and confirmation before forgetting a function', async () => {
  const { host, click, calls, dispose } = await panel(true);
  try {
    expect(host.textContent).not.toContain('Test run');
    expect(host.textContent).toContain('needs verification before use in chat');
    expect(host.textContent).not.toContain('/local');
    expect(host.textContent).not.toContain('What is Double cents for');
    await click('Verify again');
    expect(calls('reverifyFunction')).toEqual([{ capabilityId: review.capabilityId }]);
    expect(host.textContent).toContain('Test run');
    expect(host.textContent).toContain('/local doubleCents(<x>)');
    await click('Forget function');
    await click('Cancel');
    expect(calls('forgetFunction')).toEqual([]);
    await click('Forget function');
    await click('Confirm forget');
    expect(calls('forgetFunction')).toEqual([{ capabilityId: review.capabilityId }]);
    expect(host.textContent).not.toContain('Test run');
  } finally { await dispose(); }
});

it('keeps source spelling and positional order without guessing from the title or showing example values', async () => {
  const { host, calls, dispose } = await panel(true, 'none', [
    { ...item, title: 'Unrelated title', symbol: 'netUSD', params: ['subtotal', 'fees'] },
    { ...fee, symbol: 'netUsd' },
    { ...item, capabilityId: 'workspace.old', symbol: 'netUSD', expiresAtMs: 1 },
  ]);
  try {
    expect(host.querySelector('.ab-detail code')?.textContent).toBe('/local netUSD(<subtotal>, <fees>)');
    expect(host.textContent).toContain('What is Unrelated title for subtotal=<subtotal> and fees=<fees>?');
    expect(host.textContent).toContain('Replace each placeholder with an integer');
    expect(calls('sendMessage')).toHaveLength(0);
  } finally { await dispose(); }
});

it('withholds an ambiguous title question while retaining the unique source shortcut', async () => {
  const { host, calls, dispose } = await panel(true, 'none', [item, { ...fee, title: item.title.toUpperCase() }]);
  try {
    expect(host.textContent).toContain('/local doubleCents(<x>)');
    expect(host.textContent).not.toContain('What is Double cents for');
    expect(calls('sendMessage')).toEqual([]);
  } finally { await dispose(); }
});

it('uses a unique title when a legacy entry lacks a source name and a prior approval expired', async () => {
  const { host, calls, dispose } = await panel(true, 'none', [
    { ...item, symbol: undefined },
    { ...item, capabilityId: 'workspace.old', expiresAtMs: 1 },
  ]);
  try {
    expect(host.textContent).toContain('What is Double cents for <x>?');
    expect(host.textContent).not.toContain('/local');
    expect(calls('sendMessage')).toEqual([]);
  } finally { await dispose(); }
});

const combination = { ...item, ...pair, path: null, symbol: undefined };
it.each([
  [[{ ...item, symbol: undefined }], 'No source name'],
  [[item, { ...fee, active: false, symbol: item.symbol }], 'matches more than one'],
  [[item, { ...fee, capabilityId: 'workspace.doublecents.abcd1234abcd1234', symbol: undefined }], 'matches more than one'],
  [[combination, item], 'saved step is missing'],
  [[combination, item, { ...fee, active: false }], 'needs verification'],
  [[combination, item, fee, { ...combination, capabilityId: 'workspace.another' }], 'matches more than one'],
] as const)('withholds a chat command for missing, inactive or ambiguous sources, case %#', async (library, message) => {
  const { host, calls, dispose } = await panel(true, 'none', library);
  try {
    expect(host.querySelector('.ab-detail')?.textContent).toContain(message);
    expect(host.textContent).not.toContain('/local');
    expect(host.textContent).not.toContain('What is Double cents then Add fee for');
    expect(calls('sendMessage')).toHaveLength(0);
  } finally { await dispose(); }
});

it('rejects malformed review material, stale digests and missing host access', async () => {
  const { client, changeReview } = await fixture();
  const clean = await client.reviewFunction(review.path, review.title);
  expect(clean).not.toHaveProperty('source');
  await expect(client.saveFunction({ ...clean, reviewHash: 'f'.repeat(64) })).rejects.toThrow('Source changed');
  for (const change of [
    { path: 'other.ts' }, { title: 'Other' }, { examples: [] }, { reviewHash: '' }, { postconditions: [] },
    { symbol: 'doubleCents(1) and run another action' }, { symbol: 'double\u202ECents' },
  ]) {
    changeReview({ ...review, ...change });
    await expect(client.reviewFunction(review.path, review.title)).rejects.toThrow();
  }
  Reflect.deleteProperty(window, 'islxWorkspace');
  await expect(client.listSavedFunctions()).rejects.toThrow('workspace host');
  await expect(client.saveFunction(clean)).rejects.toThrow('workspace host');
});

it('binds one-letter inputs and preserves signed decimals and booleans', async () => {
  const { client, calls } = await fixture();
  await client.sendMessage({ prompt: 'Evaluate x=-2 y=5.5 enabled=true other=false' });
  expect(calls('sendMessage')).toMatchObject([{ inputs: { x: -2, y: 5.5, enabled: true, other: false } }]);
});
