// @vitest-environment happy-dom
/* The chat reads like an answer: the explanation stays in sight, code has colour, changed files take one line that
 * never hides a problem, and live work is one line that says what is happening now. */
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckpointSummary, TurnStepTraceItem } from '../src/workspace-product/workspaceClient';
import { ChangedFiles } from '../src/workspace-product/v4/changed-files';
import { codeTokens } from '../src/workspace-product/v4/code-tokens';
import { TurnActivity, foldNarration, isNarration, segmentTurn } from '../src/workspace-product/v4/turn-timeline';

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

const step = (id: string, label: string, extra: Partial<TurnStepTraceItem> = {}): TurnStepTraceItem =>
  ({ id, kind: 'tool', label, detail: 'Done', ok: true, at: 0, ...extra });

async function draw(node: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const host = document.body.appendChild(document.createElement('div'));
  await act(async () => { createRoot(host).render(node); });
  return host;
}

describe('what the agent explains stays in the reply', () => {
  it.each([
    'The discount is applied **after** tax, so a 20% coupon on a $100 cart charges $87.20 instead of $86.40.',
    'Found it: the cache key ignores the user.',
    'Let me check the grader. The failing case is empty input.',
    'Running the tests shows 3 failures.',
    "I'll keep the old endpoint because two clients still call it.",
    'Your login is stored in plain text.',
  ])('keeps "%s"', (text) => expect(isNarration(text)).toBe(false));

  it.each([
    'Let me check the grader.',
    "I'll look at how checkout computes the total before changing anything.",
    'I’ll read the config first.',
    'Now the tests.',
    'Good, now let me run the build.',
    'Checking the types next.',
    "First, I'll read the config. Then I'll run the tests.",
  ])('folds "%s"', (text) => expect(isNarration(text)).toBe(true));

  it('shows the cause between two groups of steps', () => {
    const intro = "I'll look at checkout.\n\n", cause = 'The discount is applied after tax.\n\n';
    const segs = foldNarration(segmentTurn(`${intro}${cause}Fixed.`, [
      step('a', 'Read(a.ts)', { at: intro.length }), step('b', 'Edit(a.ts)', { at: intro.length + cause.length }),
    ]));
    expect(segs.filter((s) => s.kind === 'text').map((s) => (s as { text: string }).text.trim())).toEqual(['The discount is applied after tax.', 'Fixed.']);
  });

  it('treats a Codex progress note the same way, and never shows private thoughts', () => {
    const segs = foldNarration(segmentTurn('Fixed.', [
      step('note_1', 'Thought(Let me read the cart.)'), step('a', 'Read(cart.ts)'),
      step('note_2', 'Thought(Totals ignore the discount.)'), step('thought_1', 'Thought(a private thought)'),
    ]));
    expect(segs.map((s) => (s.kind === 'text' ? s.text : s.steps.map((x) => x.id).join()))).toEqual(
      ['note_1,a', 'Totals ignore the discount.', 'thought_1', 'Fixed.']);
  });

  it('drops markdown marks from a folded line, which is shown as plain words', () => {
    const text = 'Let me check `total.ts` **first**.\n\nDone.';
    const [first] = foldNarration(segmentTurn(text, [step('a', 'Read(total.ts)', { at: text.indexOf('Done') })]));
    expect((first as { steps: TurnStepTraceItem[] }).steps[0]!.label).toBe('Thought(Let me check total.ts first.)');
  });
});

describe('code colour', () => {
  const kinds = (code: string, lang: string) => codeTokens(code, lang).filter((t) => t.kind).map((t) => `${t.kind}:${t.text}`);

  it('colours TypeScript, including comments and strings that run over several lines', () => {
    expect(kinds('const a = sum(1); // note', 'ts')).toEqual(['k:const', 'f:sum', 'n:1', 'c:// note']);
    expect(kinds('/* one\ntwo */ `a\nb`', 'tsx')).toEqual(['c:/* one\ntwo */', 's:`a\nb`']);
  });

  it('knows that # starts a comment in Python and shell, and not in TypeScript', () => {
    expect(kinds('def go(): # hi', 'python')).toEqual(['k:def', 'f:go', 'c:# hi']);
    expect(kinds('npm test # hi', 'bash')).toEqual(['c:# hi']);
    expect(kinds('this.#count', 'ts')).toEqual(['k:this']);
    expect(kinds('echo ${#list} $#', 'sh').some((k) => k.startsWith('c:'))).toBe(false);
  });

  it('leaves text it does not know alone', () => {
    expect(codeTokens("don't touch", 'text')).toEqual([{ kind: '', text: "don't touch" }]);
    expect(codeTokens('plain')).toEqual([{ kind: '', text: 'plain' }]);
  });

  it('never loses or changes a character', () => {
    const samples = [
      'a { width: 12px; color: #1bbfe3; margin: -0.5em }', 'const n = 0x1F + 10n + 1_000;', "it's 'open", '"a\\', '`${a}` /x/g',
      '/* never closed', 'SELECT * FROM t -- note', '<a href="x">don\'t</a>', '{"a": [1, true, null]}', 'x = """doc\nstring"""', 'é 🎉\t\r\n',
      readFileSync('src/workspace-product/v4/turn-timeline.tsx', 'utf8').slice(0, 15_000),
    ];
    for (const lang of ['ts', 'python', 'bash', 'css', 'html', 'json', 'sql', 'yaml', 'rust', 'text'])
      for (const code of samples) expect(codeTokens(code, lang).map((t) => t.text).join('')).toBe(code);
  });
});

describe('changed files', () => {
  const file = (relPath: string, additions: number, deletions: number) => ({ relPath, additions, deletions, hunks: [] });
  const ckpt = (extra: object = {}) => ({
    checkpointId: 'ck', requestId: 'r', conversationId: 'c', summary: '', status: 'COMMITTED', appliedToCheckout: true, recoveryLimitations: [],
    createdAt: '', affectedFiles: [file('src/total.ts', 9, 6), file('src/receipt.ts', 2, 11)], ...extra,
  }) as unknown as CheckpointSummary;
  const edit = step('e', 'Edit(src/total.ts)');
  const tests = (output: string, ok = true) => step('t', 'Bash(pnpm vitest run)', { ok, output });
  const card = (steps: TurnStepTraceItem[], extra: object = {}, on: object = {}) => draw(createElement(ChangedFiles, {
    ckpt: ckpt(extra), steps, turnId: 't', live: false, openFile: () => {}, review: () => {}, undo: () => {},
    proof: createElement('p', null, 'PROOF'), receipt: createElement('p', null, 'RECEIPT'), ...on,
  }));
  const line = (host: HTMLElement) => host.querySelector('.changed-line')!.textContent!;
  const panel = (host: HTMLElement) => host.querySelector<HTMLElement>('.changed-panel')!;

  it('take one line, with the files, receipt and Undo a click away', async () => {
    const review = vi.fn(), undo = vi.fn(), openFile = vi.fn();
    const host = await card([edit, tests('Tests  42 passed (42)')], {}, { review, undo, openFile });
    expect(line(host)).toBe('2 files changed+11−1742 tests passedReview');
    expect(panel(host).hidden).toBe(true);
    const toggle = host.querySelector<HTMLButtonElement>('.changed-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(panel(host).id);
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel(host).hidden).toBe(false);
    expect(panel(host).textContent).toMatch(/src\/total\.ts.*src\/receipt\.ts.*PROOF.*RECEIPT.*Undo/);
    await act(async () => { [...host.querySelectorAll('button')].filter((b) => /^(Review|Undo|src\/total\.ts)$/.test(b.textContent!)).forEach((b) => b.click()); });
    expect([review.mock.calls.length, undo.mock.calls.length, openFile.mock.calls]).toEqual([1, 1, [['src/total.ts']]]);
  });

  it.each([
    ['failing tests', [edit, tests('Tests  3 failed | 39 passed (42)', false)], {}, 'Tests: 3 failed · 39 passed'],
    ['tests nobody ran', [edit], {}, 'Tests not run'],
    ['tests older than the last change', [tests('Tests  42 passed (42)'), edit], {}, 'Tests ran before the last change'],
    ['a failed typecheck beside passing tests', [edit, tests('Tests  42 passed (42)'), step('c', 'Bash(tsc --noEmit)', { ok: false, output: 'error TS2322' })], {}, 'Typecheck: 1 error'],
    ['a change that was undone', [edit], { status: 'ROLLED_BACK' }, 'Undone'],
    ['a change that waits for approval', [edit], { status: 'AWAITING_APPROVAL', appliedToCheckout: false }, 'awaiting approval'],
  ])('say %s on the line itself, without opening it', async (_name, steps, extra, words) => {
    const host = await card(steps as TurnStepTraceItem[], extra);
    expect(panel(host).hidden).toBe(true);
    expect(line(host)).toContain(words);
  });

  it('offer no Undo once undone, or before the change is in the project', async () => {
    for (const extra of [{ status: 'ROLLED_BACK' }, { appliedToCheckout: false }])
      expect((await card([edit], extra)).querySelector('[data-testid="undo-turn-btn"]')).toBeNull();
  });

  it('claim nothing about tests while the agent still works', async () => {
    expect(line(await card([edit], {}, { live: true }))).toBe('2 files changed+11−17Review');
  });
});

describe('live work', () => {
  const live = (steps: TurnStepTraceItem[], extra: object = {}) => draw(createElement(TurnActivity, {
    steps, working: true, writing: false, stopped: false, expanded: false, toggle: () => {}, panelId: 'p', ...extra }));
  const says = (host: HTMLElement) => host.querySelector('[role="status"]')!.textContent;

  it('is one line that names what is happening now', async () => {
    const host = await live([step('1', 'Read(src/cart.ts)'), step('2', 'Edit(src/total.ts)', { detail: 'Running', ok: undefined })]);
    expect(says(host)).toBe('Editing total.ts');
    expect(host.querySelectorAll('li')).toHaveLength(0);
    expect(host.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('names a command, and says what it is doing between steps', async () => {
    expect(says(await live([step('1', 'Bash(make deploy)', { detail: 'Running', ok: undefined })]))).toBe('Running make deploy');
    expect(says(await live([step('1', 'Read(a.ts)')], { writing: true }))).toBe('Writing');
    expect(says(await live([step('1', 'Thought(a secret)', { detail: 'Running', ok: undefined })]))).toBe('Thinking');
  });
});

describe('the chat is calm in every theme', () => {
  const css = (file: string) => readFileSync(`src/workspace-product/v4/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  it('no theme draws a pattern or picture behind the words', () => {
    for (const file of ['signatures.css', 'blueprint.css', 'themes.css']) {
      const drawn = [...css(file).matchAll(/([^{};]*\.conversation(?![\w-])[^{};]*)\{([^{}]*)/g)]
        .filter(([, selector, body]) => /\.conversation(?![\w-])(?::[\w-]+(?:\([^)]*\))?)*\s*(?:,|\)|$)/.test(selector!) && /var\(--(?:material|seam|light|frame)/.test(body!));
      expect(drawn.map(([, selector]) => `${file}: ${selector!.trim()}`)).toEqual([]);
    }
  });

  it('Blueprint keeps its lettering and square corners out of the chat, unless the person picked a typeface', () => {
    const sheet = css('blueprint.css');
    expect(/&\[data-type="theme"\] \.conversation \{ --conversation-font: -apple-system/.test(sheet)).toBe(true);
    expect(sheet.match(/:is\(([^)]*)\) \{ --radius-sm: 0px/)![1]).not.toContain('.conversation');
    expect(sheet.match(/:is\(([^)]*)\) \{ --radius-sm: 0px/)![1]).toContain('.home-hero__ask');
  });
});
