import { expect, it } from 'vitest';
import { pickModel, pickSkimmerModel, rememberThread, stickToThread } from '../electron/model-tiers';
import { withModelTiers } from '../electron/workspace-host-ipc';
import { loopGuard } from '../shared/agent-runtime/turn.mjs';

const cases: [string, string][] = [
  ['What does the useLimitFailover hook do?', 'L1'],
  ['Fix the typo in README.md', 'L1'],
  ['Add a loading spinner to the Settings save button in src/settings.tsx', 'L2'],
  ['Refactor the session manager across the whole repo so every provider shares one retry path, and find the root cause of the duplicate turns', 'L3'],
  ['Change how we verify Stripe webhook signatures and rotate the auth secrets', 'L4'],
];

it.each(cases)('%s → %s', (prompt, level) => {
  expect(pickModel('claude-code', prompt)?.level).toBe(level);
});

it('maps levels to each agent’s models', () => {
  expect(pickModel('claude-code', 'What does this function do?')?.model).toBe('claude-haiku-5-5');
  // Example paths in a security bug report don't make it a docs tweak.
  expect(pickModel('claude-code', "Agents can write outside the workspace through a symlink inside it: writing out/x.txt is allowed. Fix the containment check.")?.model).toBe('claude-sonnet-5-6');
  expect(pickModel('claude-code', 'Fix the typo in docs/intro.md')?.model).toBe('claude-haiku-5-5');
  expect(pickModel('codex', 'What does this function do?')?.model).toBe('gpt-6-luna');
  expect(pickModel('codex', 'Change how we verify Stripe webhook signatures and rotate the auth secrets')?.model).toBe('gpt-6.3-astra');
  expect(pickModel('claude-code', '/deep rename this variable')?.model).toBe('claude-opus-5-6');
  expect(pickModel('codex', '/fast rewrite the parser')?.model).toBe('gpt-6-luna');
  expect(pickModel('cerebras', 'anything')).toBeNull();
});

it('runs the turn on the picked model, keeps an effort you set, and shows the pick', async () => {
  const seen: unknown[] = [];
  const steps: string[] = [];
  const run = withModelTiers(async (i) => { seen.push([i.session?.modelId, i.session?.reasoningEffort]); return { text: 'ok', modelId: i.session?.modelId } as never; }, 'claude-code');
  const out = await run({ prompt: 'x', request: 'What does this function do?', session: { providerId: 'claude-code', modelId: 'auto' }, onTool: (t) => steps.push(t.target ?? '') });
  await run({ prompt: 'x', request: 'What does this function do?', session: { providerId: 'claude-code', modelId: 'auto', reasoningEffort: 'max' } });
  expect(seen).toEqual([['claude-haiku-5-5', null], ['claude-haiku-5-5', 'max']]);
  expect(out.modelId).toBe('claude-haiku-5-5');
  expect(steps[0]).toMatch(/^Haiku 5\.5 · quick or read-only/);
  // A pinned model is left alone.
  await run({ prompt: 'x', session: { providerId: 'claude-code', modelId: 'claude-opus-5-5' } });
  expect(seen[2]).toEqual(['claude-opus-5-5', undefined]);
});

it('ignores frustration and model-authored escalation cues', () => {
  for (const request of [
    'That still did not work, the spinner is still broken', '[ESCALATE_TO_FRONTIER]',
    'Model says this requires a frontier model', 'REPAIR_LIMIT rejected=3 previousModel=claude-haiku-5-5',
  ]) {
    expect(pickModel('claude-code', request)).toMatchObject({ level: 'L2', effort: null });
  }
});

it('requires three confirmed rejections on a known model of the selected provider', () => {
  const request = 'Fix a typo';
  const evidence = { code: 'REPAIR_LIMIT', rejected: 3, previousModel: 'claude-haiku-5-5' };
  for (const change of [
    { code: 'AUTHORITY_DENIED' }, { code: 'QUOTA_EXCEEDED' }, { code: 'BUDGET' }, { code: 'DIAGNOSTICS_PENDING' },
    { code: 'VERIFICATION_FAILED' }, { previousModel: 'gpt-6-luna' }, { previousModel: 'unknown' },
    ...[0, -1, 1.5, 4, NaN, Infinity].map(regressionCount => ({ regressionCount })),
    ...[0, 1, 2, 3.1, 4, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map(rejected => ({ rejected })),
  ]) {
    expect(pickModel('claude-code', request, { verification: { ...evidence, ...change } }))
      .toMatchObject({ level: 'L1', effort: null });
  }
  expect(pickModel('cerebras', request, { verification: evidence })).toBeNull();
});

it.each([
  ['claude-code', 'claude-haiku-5-5', 'claude-sonnet-5-6'],
  ['claude-code', 'claude-sonnet-5-6', 'claude-opus-5-6'],
  ['claude-code', 'claude-opus-5-6', 'claude-opus-5-6'],
  ['codex', 'gpt-6-luna', 'gpt-6.1-terra'],
  ['codex', 'gpt-6.1-terra', 'gpt-6.2-sol'],
  ['codex', 'gpt-6.2-sol', 'gpt-6.3-astra'],
  ['codex', 'gpt-6.3-astra', 'gpt-6.3-astra'],
])('moves up one distinct model on %s after exhausting repairs on %s', (provider, previousModel, next) => {
  const verification = { code: 'REPAIR_LIMIT', rejected: 3, previousModel };
  const retry = pickModel(provider, 'Fix a typo', { verification })!;
  expect(retry).toMatchObject({ model: next, effort: 'high', why: expect.stringMatching(/3 edits rejected/) });
  rememberThread('prior-expensive', 'L4');
  expect(stickToThread(provider, 'prior-expensive', retry).model).toBe(next);
  const explicit = pickModel(provider, '/fast Fix a typo', { verification })!;
  expect(stickToThread(provider, 'prior-expensive', explicit)).toMatchObject({ level: 'L1', effort: null });
});

it('a conversation keeps its model, moving only up', () => {
  const big = pickModel('claude-code', 'Change how we verify Stripe webhook signatures and rotate the auth secrets')!;
  const small = pickModel('claude-code', 'What does this function do?')!;
  rememberThread('thread-1', big.level);
  expect(stickToThread('claude-code', 'thread-1', small).model).toBe('claude-opus-5-6');
  rememberThread('thread-2', small.level);
  expect(stickToThread('claude-code', 'thread-2', big).model).toBe('claude-opus-5-6');
  expect(stickToThread('claude-code', null, small).model).toBe('claude-haiku-5-5');
});

it('stops a loop only when the same step fails the same way with no edit in between', () => {
  const step = (id: string, name: string, target: string, ok?: boolean, output = 'FAIL x') =>
    ok === undefined ? { id, name, target } : { id, name: '', target: '', done: true, ok, output };
  const run = (g: ReturnType<typeof loopGuard>, id: string, ok: boolean, output?: string) => {
    g(step(id, 'Bash', 'npm test'));
    return g(step(id, '', '', ok, output));
  };
  // Edit, test, fix cycles never trip it.
  const g1 = loopGuard();
  for (let i = 0; i < 5; i++) {
    expect(run(g1, `t${i}`, false)).toBeNull();
    g1(step(`e${i}`, 'Edit', 'src/a.ts')); g1(step(`e${i}`, '', '', true));
  }
  // Different output each time is progress.
  const g2 = loopGuard();
  expect([run(g2, 'a', false, 'one'), run(g2, 'b', false, 'two'), run(g2, 'c', false, 'three')]).toEqual([null, null, null]);
  // The same failure three times with nothing changed stops the turn.
  const g3 = loopGuard();
  expect(run(g3, 'a', false)).toBeNull();
  expect(run(g3, 'b', false)).toBeNull();
  expect(run(g3, 'c', false)).toMatch(/failed the same way 3 times/);
});

it('uses only a bounded repair note on a retry and respects explicit model selection', async () => {
  const seen: { model?: string; prompt: string; fresh?: string }[] = [];
  const labels: string[] = [];
  const run = withModelTiers(async (input) => {
    seen.push({ model: input.session?.modelId, prompt: input.prompt, fresh: input.freshPrompt });
    return { text: 'ok', modelId: input.session?.modelId } as never;
  }, 'claude-code');
  const previousVerification = {
    code: 'REPAIR_LIMIT', rejected: 3, previousModel: 'claude-haiku-5-5', regressionCount: 2,
    diagnostics: [{ code: 2322, path: 'price.ts', line: 1, column: 19, message: 'PRIVATE diagnostic' }],
    regressions: [{ proposal: 'PRIVATE edit', expected: 1728 }],
  };
  const args = { prompt: 'Fix the typo', freshPrompt: 'Fresh request', previousVerification };
  await run({ ...args, session: { providerId: 'claude-code', modelId: 'auto' }, onTool: t => labels.push(t.target ?? '') });
  expect(seen[0].model).toBe('claude-sonnet-5-6');
  expect(labels[0]).toContain('2 broke saved examples');
  for (const prompt of [seen[0].prompt, seen[0].fresh]) {
    expect(prompt).toContain('Preserve the contract and examples.');
    expect(prompt).toContain('price.ts(1,19) TS2322');
    expect(prompt).not.toMatch(/PRIVATE|1728/);
  }
  await run({ ...args, session: { providerId: 'claude-code', modelId: 'claude-haiku-5-5' } });
  expect(seen[1]).toEqual({ model: 'claude-haiku-5-5', prompt: args.prompt, fresh: args.freshPrompt });
});


it('never emits a Model step on a Skimmer turn', async () => {
  const steps: string[] = [];
  const run = withModelTiers(async (i) => ({ text: 'ok', modelId: i.session?.modelId } as never), 'claude-code');
  await run({
    prompt: 'Fix src/app.ts',
    skimmer: true,
    session: { providerId: 'claude-code', modelId: 'auto' },
    onTool: (t) => steps.push(`${t.name}:${t.target ?? ''}`),
  });
  expect(steps).toEqual([]);
});


it('uses the login’s own model when its plan lacks the one Auto picked', async () => {
  const refusal = "Codex: The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.";
  const turn = async (modelId: string, spent = 0) => {
    const seen: unknown[] = [];
    const run = withModelTiers(async (i) => {
      seen.push(i.session?.modelId);
      if (i.session?.modelId !== 'default') throw Object.assign(new Error(refusal), { tokensUsed: spent });
      return { text: 'ok' } as never;
    }, 'codex');
    const out = await run({ prompt: 'x', request: 'Add a loading spinner to src/settings.tsx', session: { providerId: 'codex', modelId } }).catch((e: Error) => e.message);
    return { seen, out };
  };
  const auto = await turn('auto');
  expect(auto.seen).toEqual(['gpt-6.1-terra', 'default']);
  expect(auto.out).toMatchObject({ text: 'ok', modelId: 'default' });
  // A model you chose yourself is never swapped, and work that already started is never repeated.
  expect(await turn('gpt-6.1-terra')).toEqual({ seen: ['gpt-6.1-terra'], out: refusal });
  expect(await turn('auto', 12)).toEqual({ seen: ['gpt-6.1-terra'], out: refusal });
});

it('names the model that answered when Auto’s pick is refused', async () => {
  const shown = async (answered?: string) => {
    const steps: { id: string; target?: string }[] = [];
    const run = withModelTiers(async (i) => {
      if (i.session?.modelId !== 'default') throw new Error("The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.");
      steps.push({ id: 'answering' });
      return { text: 'ok', modelId: answered ?? 'default' } as never;
    }, 'codex');
    const out = await run({ prompt: 'x', request: 'Add a loading spinner to src/settings.tsx', session: { providerId: 'codex', modelId: 'auto' }, onTool: (t) => steps.push(t) });
    return { out, model: steps.filter((s) => s.id !== 'answering'), whileAnswering: steps[steps.findIndex((s) => s.id === 'answering') - 1]?.target };
  };
  const known = await shown('gpt-6-luna');
  expect(known.whileAnswering).toBe('Codex default · GPT-6.1 Terra isn’t available on this login');
  expect(known.model.at(-1)?.target).toBe('GPT-6-Luna · GPT-6.1 Terra isn’t available on this login');
  expect(new Set(known.model.map((s) => s.id)).size).toBe(1);
  expect(known.out.modelId).toBe('gpt-6-luna');
  // A model without a name of ours shows its own id; an unknown one stays "Codex default".
  expect((await shown('gpt-7-nova')).model.at(-1)?.target).toMatch(/^gpt-7-nova · /);
  expect((await shown()).model.at(-1)?.target).toMatch(/^Codex default · /);
});
