import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { createWorkspaceHost } from '../src/index.mjs';
import { warmWorkspace, repairChoices } from '../src/edit-precheck.mjs';
import { acquireEditHook } from '../src/edit-hook.mjs';
import { beforeRepair, learnedRepairChoice, isTeacher, requestedRepair } from '../src/learned-repairs.mjs';

const fn = (name, x, expr) =>
  'export function ' + name + '(' + x + ': number): number { return ' + expr + '; }';
const spec = (fnName, x, factor = 7) =>
  JSON.stringify({
    fnName,
    params: [x],
    normativeContract: {
      preconditions: ['input.' + x + ' >= 0', 'input.' + x + ' <= 10000'],
      postconditions: ['result.value == input.' + x + ' * ' + factor],
    },
    independentTestVectors: [
      { args: [13], expected: 13 * factor },
      { args: [49], expected: 49 * factor },
    ],
  });
const broken = fn('weekly', 'days', 'days * 8');
const fixed = fn('weekly', 'days', 'days * 7');
const student = fn('convert', 'units', 'units * 9');
const teacherModel = 'claude-opus-4-6';
const studentModel = 'qwen/qwen2.5-coder-3b';
async function setup(t, git = true, scales = []) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-learn-')));
  const root = join(dir, 'project');
  mkdirSync(root);
  if (git) execFileSync('git', ['init', '-q', root]);
  const put = (file, s) => writeFileSync(join(root, file), s);
  const get = (file) => readFileSync(join(root, file), 'utf8');
  put('tsconfig.json', '{"compilerOptions":{"strict":true,"types":[],"skipLibCheck":true}}');
  put('teacher.ts', broken);
  put('teacher.islx.json', spec('weekly', 'days'));
  put('student.ts', student);
  put('student.islx.json', spec('convert', 'units'));
  for (const [index, scale] of scales.entries()) {
    const name = 'scale' + index;
    put(name + '.ts', fn(name, 'value', 'value * 19'));
    put(name + '.islx.json', spec(name, 'value', scale));
  }
  let host, answer;
  const seen = [];
  const runner = async (input) => {
    seen.push(input);
    return { text: 'Provider response', tokensUsed: 57, ...(await answer(input)) };
  };
  const options = {
    workspaceRoot: root,
    stateDir: join(dir, 'state'),
    signingKeyPair: normalizeSigningKeyPair(),
    loadEcosystem: false,
    providers: { 'claude-code': runner, openrouter: runner },
  };
  const open = async () => {
    await host?.close();
    host = await createWorkspaceHost(options);
    assert.equal((await host.openProject(root, { waitForReflexes: false })).ok, true);
    assert.equal((await warmWorkspace(root, ['teacher.ts', 'student.ts'])).status, 'READY');
  };
  t.after(async () => {
    await host?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await open();
  const bridge = (op, payload = {}) => host.handleBridgeCommand({ type: 'workspace.' + op, payload });
  const chat = async (providerId, modelId) =>
    (await bridge('createConversation', { providerId, modelId })).conversation.conversationId;
  const send = async (id, prompt, run, extra = {}) => {
    answer = run;
    return bridge('sendMessage', { conversationId: id, prompt, ...extra });
  };
  const teacher = await chat('claude-code', teacherModel);
  const learner = await chat('openrouter', studentModel);
  const teach = async (content = fixed, extra = {}) =>
    send(teacher, 'Repair teacher.ts', () => ({
      proposedEdits: [{ path: 'teacher.ts', content }],
      ...extra,
    }));
  const ask = async (run = () => ({})) => send(learner, 'Repair student.ts', run);
  return {
    root,
    put,
    get,
    open,
    seen,
    chat,
    bridge,
    send,
    teacher,
    learner,
    teach,
    ask,
    get host() {
      return host;
    },
  };
}
async function native(f) {
  const hook = await acquireEditHook(f.root, 0);
  try {
    const socket = createConnection({ path: hook.env.SKIMPCODE_EDIT_SOCKET });
    socket.end(
      JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: 'teacher.ts', content: fixed },
        cwd: f.root,
      }),
    );
    const chunks = [];
    for await (const c of socket) chunks.push(c);
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), {});
    f.put('teacher.ts', fixed);
    return { editVerification: hook.finish() };
  } finally {
    hook.release();
  }
}
test('a proven frontier publication transfers across conversations and restart through the signed library', async (t) => {
  const f = await setup(t);
  const first = await f.teach();
  assert.equal(first.ok, true, first.reason);
  assert.equal(
    first.turn.repairLesson?.status,
    'promoted',
    JSON.stringify({
      proof: first.turn.verification?.precheck?.contracts,
      suggestion: first.turn.functionSuggestion,
      model: first.turn.executedModelId,
      provider: first.turn.providerId,
      review: first.turn.review,
    }),
  );
  const record = f.host.runtime.state.getEntity('turn', first.turn.turnId).state.learnedRepair;
  assert.equal(first.receipt.core.learnedRepairSha256, f.host._sha256(record));
  assert.equal(record.failedBefore, 2);
  assert.doesNotMatch(JSON.stringify(record), /weekly|days|teacher\.ts|return|Repair teacher/);
  await f.open();
  const next = await f.ask((input) => {
    assert.match(input.prompt, /ISLX repair suggestion/);
    assert.doesNotMatch(input.prompt, /days|weekly|teacher\.ts/);
    assert.match(input.freshPrompt, /units \* 7/);
    const [, replacement] = input.prompt.match(/with "([^"]+)"/);
    const choices = repairChoices('student.ts', student, 'Repair student.ts', f.root);
    assert.equal(choices.length, 1);
    assert.equal(choices[0].replacement, replacement);
    assert.equal(choices[0].scope, 'convert');
    assert.deepEqual(repairChoices('student.ts', student, 'Repair student.ts', 'different'), []);
    assert.deepEqual(repairChoices('student.ts', student + ' ', 'Repair student.ts', f.root), []);
    return { proposedEdits: [{ path: 'student.ts', content: student.replace('units * 9', replacement) }] };
  });
  assert.equal(next.ok, true, next.reason);
  assert.equal(next.turn.repairLesson.status, 'reproduced');
  assert.equal(next.receipt.core.repairLesson.sourceReceipt, first.receipt.receiptId);
  assert.equal(next.turn.verification.precheck.contracts, 'VERIFIED');
  assert.equal(f.get('student.ts'), fn('convert', 'units', '(units * 7)'));
  assert.equal(f.seen.length, 2);
  assert.deepEqual(repairChoices('student.ts', student, 'Repair student.ts', f.root), []);
});
test('native frontier tool checks can teach without a filename in the prompt', async (t) => {
  const f = await setup(t);
  const result = await f.send(f.teacher, 'Fix the incorrect scaling factor', () => native(f));
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.turn.repairLesson?.status, 'promoted');
  const next = await f.ask();
  assert.equal(next.turn.repairLesson?.status, 'suggested');
  assert.equal(f.get('student.ts'), student);
});

test('only recognized frontier routes teach, and destination prompts must identify one repair', () => {
  assert.equal(isTeacher('codex', 'gpt-5.4'), true);
  assert.equal(isTeacher('codex', 'gpt-5-mini'), false);
  assert.equal(isTeacher('openrouter', 'anthropic/claude-opus-4.6'), true);
  assert.equal(isTeacher('custom', 'gpt-5'), false);
  assert.equal(isTeacher('openrouter', studentModel), false);
  assert.equal(requestedRepair('Repair @src/weekly.ts.'), 'src/weekly.ts');
  for (const prompt of [
    'Repair ../teacher.ts',
    'Explain teacher.ts',
    'Fix student.ts and teacher.ts',
    'Repair student.test.ts',
  ]) {
    assert.equal(requestedRepair(prompt), undefined, prompt);
  }
});

test('an equivalent rewrite without a failing original example cannot teach', async (t) => {
  const f = await setup(t);
  f.put('teacher.ts', fn('weekly', 'days', 'days * 7 + 0'));
  await warmWorkspace(f.root, ['teacher.ts']);
  const result = await f.teach();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.turn.verification.precheck.contracts, 'VERIFIED');
  assert.equal(result.turn.repairLesson, undefined);
});

test('successful edits with no model invocation or with changed evidence cannot teach', async (t) => {
  const f = await setup(t);
  const local = await f.teach(fixed, { modelInvoked: false });
  assert.equal(local.ok, true, local.reason);
  assert.equal(local.turn.repairLesson, undefined);
  f.put('teacher.ts', broken);
  await warmWorkspace(f.root, ['teacher.ts']);
  const changed = await f.send(f.teacher, 'Repair teacher.ts', () => {
    f.put('teacher.islx.json', spec('weekly', 'days') + '\n');
    return { proposedEdits: [{ path: 'teacher.ts', content: fixed }] };
  });
  assert.equal(changed.ok, true, changed.reason);
  assert.equal(changed.turn.repairLesson, undefined);
  assert.equal((await f.ask()).turn.repairLesson, undefined);
});

test('an explicit non-Git baseline supports reuse but student proof, source freshness and ledger integrity remain mandatory', async (t) => {
  const f = await setup(t, false);
  assert.equal((await f.teach()).turn.repairLesson?.status, 'promoted');
  const misses = async () => {
    const result = await f.ask();
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.turn.repairLesson, undefined);
    assert.doesNotMatch(f.seen.at(-1).prompt, /ISLX repair suggestion/);
  };
  f.put('student.islx.json', spec('convert', 'units', 6));
  await misses();
  f.put('student.islx.json', spec('convert', 'units'));
  f.put('student.ts', student.replace('units * 9', 'units /* hidden */ * 9'));
  await misses();
  f.put('student.ts', student);
  f.put('teacher.ts', fixed + ' ');
  await misses();
  f.put('teacher.ts', fixed);
  f.put('teacher.islx.json', spec('weekly', 'days') + ' ');
  await misses();
  f.put('teacher.islx.json', spec('weekly', 'days'));
  assert.equal((await f.ask()).turn.repairLesson?.status, 'suggested');
  const context = {
    path: 'student.ts',
    root: f.root,
    canRead: () => true,
    active: () => true,
    locks: { scope: [] },
  };
  context.original = beforeRepair(f.host, context);
  assert.ok(context.original);
  let checked = false;
  const invalid = Object.assign(Object.create(f.host), {
    runtime: {
      ...f.host.runtime,
      state: {
        verifyLedger() {
          checked = true;
          return { valid: false };
        },
      },
    },
  });
  assert.equal(await learnedRepairChoice(invalid, context), undefined);
  assert.equal(checked, true);
  const source = f.host.conversations.get(f.teacher);
  source.archivedAt = new Date().toISOString();
  await misses();
});

test('example filtering finds older repairs across many similar patterns and abstains on ambiguity', async (t) => {
  const scales = [3, 4, 5, 6, 7];
  const f = await setup(t, true, scales);
  assert.equal((await f.teach()).turn.repairLesson?.status, 'promoted');
  for (const [index, scale] of scales.entries()) {
    const name = 'scale' + index;
    const path = name + '.ts';
    const content = fn(name, 'value', 'value * ' + scale + (scale === 7 ? ' + 0' : ''));
    await warmWorkspace(f.root, [path]);
    const result = await f.send(f.teacher, 'Fix ' + path, () => ({ proposedEdits: [{ path, content }] }));
    assert.equal(result.turn.repairLesson?.status, 'promoted', result.reason);
    if (index === 3) assert.equal((await f.ask()).turn.repairLesson?.status, 'suggested');
  }
  assert.equal((await f.ask()).turn.repairLesson, undefined);
  assert.doesNotMatch(f.seen.at(-1).prompt, /ISLX repair suggestion/);
});

if (process.env.ISLX_LOCAL_REPAIR_EVAL === '1') {
  test('local Qwen 3B uses a signed, independently proven fixture repair', async (t) => {
    const f = await setup(t);
    const first = await f.teach();
    assert.equal(first.turn.repairLesson?.status, 'promoted');
    await f.open();
    const next = await f.ask(async (input) => {
      const model = 'qwen2.5-coder:3b';
      const response = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST',
        signal: AbortSignal.timeout(90000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          options: { temperature: 0, seed: 42, num_ctx: 4096, num_predict: 128 },
          format: {
            type: 'object',
            properties: { expression: { type: 'string' } },
            required: ['expression'],
            additionalProperties: false,
          },
          messages: [
            {
              role: 'system',
              content:
                'Return only the replacement TypeScript return expression as JSON. Use a verified ISLX suggestion verbatim when supplied.',
            },
            { role: 'user', content: input.prompt + '\nstudent.ts\n' + f.get('student.ts') },
          ],
        }),
      });
      assert.equal(response.ok, true, response.statusText);
      const data = await response.json();
      const { expression } = JSON.parse(data.message.content);
      assert.match(expression, /^[\w ()*+-]{1,100}$/);
      t.diagnostic(
        JSON.stringify({
          model: data.model,
          input: data.prompt_eval_count,
          output: data.eval_count,
          expression,
        }),
      );
      return {
        tokensUsed: data.prompt_eval_count + data.eval_count,
        proposedEdits: [{ path: 'student.ts', content: student.replace('units * 9', expression) }],
      };
    });
    assert.equal(next.ok, true, next.reason);
    assert.equal(next.turn.verification.precheck.contracts, 'VERIFIED');
    assert.equal(next.turn.repairLesson?.status, 'reproduced');
    assert.equal(next.receipt.core.repairLesson.sourceReceipt, first.receipt.receiptId);
  });
}

test('a formula transfers by parameter position across renamed functions with different witnesses', async (t) => {
  const f = await setup(t);
  function prepare(file, name, base, qty, pairs) {
    const signature = 'export function ' + name + '(' + base + ': number, ' + qty + ': number): number';
    const body = signature + ' { return ' + base + ' - ' + qty + ' * 3; }';
    f.put(file + '.ts', body);
    f.put(
      file + '.islx.json',
      JSON.stringify({
        fnName: name,
        params: [base, qty],
        normativeContract: {
          preconditions: [base, qty].flatMap((id) => ['input.' + id + ' >= 0', 'input.' + id + ' <= 1000']),
          postconditions: ['result.value == input.' + base + ' + input.' + qty + ' * 3'],
        },
        independentTestVectors: pairs.map(([x, y]) => ({ args: [x, y], expected: x + 3 * y })),
      }),
    );
    return body;
  }
  const original = prepare('teacher', 'shipping', 'minimum', 'pieces', [
    [10, 1],
    [20, 2],
  ]);
  const destination = prepare('student', 'invoice', 'fee', 'orders', [
    [11, 4],
    [7, 8],
    [0, 0],
  ]);
  await warmWorkspace(f.root, ['teacher.ts', 'student.ts']);
  const source = await f.teach(original.replace(' - ', ' + '));
  assert.equal(source.turn.repairLesson?.status, 'promoted', source.reason);
  const next = await f.ask((input) => {
    const [choice] = repairChoices('student.ts', destination, input.prompt, f.root);
    assert.equal(choice.replacement, '(fee + (orders * 3))');
    assert.doesNotMatch(input.prompt, /shipping|minimum|pieces/);
    return {
      proposedEdits: [
        { path: 'student.ts', content: destination.replace(choice.target, choice.replacement) },
      ],
    };
  });
  assert.equal(next.turn.repairLesson?.status, 'reproduced', next.reason);
  assert.equal(next.turn.repairLesson.tests, 3);
  assert.equal(next.turn.verification.precheck.contracts, 'VERIFIED');
});
