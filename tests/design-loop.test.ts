import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' }, ipcMain: { handle: () => undefined }, BrowserWindow: class {} }));

import { countRepairs, designContract, setDesignCheck } from '../electron/design-contract';
import { routesOf, withDesignCheck, type DesignCheckOptions, type ProofBundle } from '../electron/design-loop';
import type { AgentToolStep, DesktopProviderTurnInput, DesktopProviderTurnOutput } from '../electron/workspace-host-ipc';

let tmp: string, root: string, stateDir: string;
const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root, encoding: 'utf8' }).trim();
const commit = () => { git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'start'); };
const PAGE = 'export default function Page() {\n  return <main><h1>Invoices due this week</h1></main>;\n}\n';

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'design-loop-')));
  root = join(tmp, 'project');
  stateDir = join(tmp, 'state');
  put('package.json', '{"name":"p","dependencies":{"react":"19.0.0","next":"16.0.0"}}');
  put('app/page.tsx', PAGE);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const bad = (ruleId: string, line = 2): ProofBundle['violations'][number] =>
  ({ ruleId, severity: 'blocker', message: `${ruleId} is wrong`, sourceLoc: `app/page.tsx:${line}:3`, selector: 'h1' });
const proof = (...violations: ProofBundle['violations'][number][]): ProofBundle => ({
  verdict: violations.length ? 'NO_SHIP' : 'SHIP', routes: ['/'], metrics: { passesRun: 3 }, chaos: { dataSource: 'none' }, changedSeen: true,
  fingerprint: 'header main>h1', screenshots: {}, incomplete: [], violations,
});

/** A model that writes a new version of the page on every turn. */
function model(opts: Partial<DesignCheckOptions> & { readonly edit?: (n: number) => void } = {}) {
  const prompts: DesktopProviderTurnInput[] = [];
  const steps: AgentToolStep[] = [];
  const run = withDesignCheck(async (input) => {
    prompts.push(input);
    const n = prompts.length;
    if (opts.edit) opts.edit(n);
    else {
      input.onTool?.({ id: `e${n}`, name: 'Edit', target: 'app/page.tsx' });
      put('app/page.tsx', PAGE.replace('this week', `in week ${n}`));
    }
    return { text: `turn ${n}`, tokensUsed: 10, cachedTokens: 0, providerSessionId: 'thread-1', modelInvoked: true } as unknown as DesktopProviderTurnOutput;
  }, { stateDir, root: () => root, previewUrl: () => 'http://localhost:3000', ...opts });
  const base = () => ({ root, tree: git('rev-parse', 'HEAD^{tree}'), overlapped: () => false, settle: () => undefined });
  const send = (more: Partial<DesktopProviderTurnInput> = {}) => run({ prompt: 'restyle the page', request: 'restyle the page', base: base(), onTool: (s: AgentToolStep) => steps.push(s), ...more } as DesktopProviderTurnInput);
  return { send, prompts, steps, checks: () => steps.filter((s) => s.name === 'Design check' && s.done) };
}

describe('the design check after a turn', () => {
  it('sends back what fails with its code, on the same thread, and stops once it passes', async () => {
    commit();
    const answers = [proof(bad('CONTRAST')), proof()];
    const m = model({ browser: async () => answers.shift()! });
    const out = await m.send();
    expect(m.prompts).toHaveLength(2);
    expect(m.prompts[1]!.prompt).toContain('CONTRAST is wrong');
    expect(m.prompts[1]!.prompt).toContain('Invoices due in week 1');
    expect(m.prompts[1]!.session?.providerSessionId).toBe('thread-1');
    expect(m.prompts[1]!.repairOf).toBe('restyle the page');
    expect(m.checks().map((s) => s.summary)).toEqual(['1 problem, sent back', 'All fixed']);
    expect(out.tokensUsed).toBe(20);
    expect(out.text).toBe('turn 1\n\nturn 2');
    const [dir] = readdirSync(join(stateDir, 'design-checks'));
    expect(JSON.parse(readFileSync(join(stateDir, 'design-checks', dir!, 'ui-proof-bundle.json'), 'utf8'))).toMatchObject({ verdict: 'SHIP', repairs: 1 });
  });

  it('never repairs more than three times, and says what is left', async () => {
    commit();
    let n = 0;
    const m = model({ browser: async () => proof(bad(`RULE_${n++}`)) });
    const out = await m.send();
    expect(m.prompts).toHaveLength(4);
    expect(out.text).toContain('1 problem left');
    expect(out.text).toContain('RULE_3 is wrong');
  });

  it('stops after one try that solved nothing', async () => {
    commit();
    const m = model({ browser: async () => proof(bad('CONTRAST')) });
    const out = await m.send();
    expect(m.prompts).toHaveLength(2);
    expect(out.text).toContain('left them as they are');
  });

  it('leaves out what was already wrong before the turn', async () => {
    commit();
    const m = model({ browser: async () => proof({ ...bad('CONTRAST'), mine: false }) });
    await m.send();
    expect(m.prompts).toHaveLength(1);
  });

  it('adds nothing to a turn that changes no page, and nothing at all when switched off', async () => {
    commit();
    const quiet = model({ edit: () => undefined, browser: async () => { throw new Error('opened'); } });
    expect((await quiet.send()).text).toBe('turn 1');
    const server = model({ edit: () => put('server.ts', 'export const a = 1;\n'), browser: async () => { throw new Error('opened'); } });
    await server.send();
    expect([...quiet.steps, ...server.steps]).toEqual([]);
    setDesignCheck(stateDir, false);
    const off = model({ browser: async () => proof(bad('CONTRAST')) });
    await off.send();
    expect(off.prompts).toHaveLength(1);
    expect(off.checks()).toEqual([]);
    expect(existsSync(join(stateDir, 'design-checks'))).toBe(false);
  });

  it('keeps the finished work and says so when the repair fails', async () => {
    commit();
    let n = 0;
    const run = withDesignCheck(async (input) => {
      if (++n === 2) throw new Error('usage limit reached');
      input.onTool?.({ id: 'e', name: 'Edit', target: 'app/page.tsx' });
      put('app/page.tsx', PAGE.replace('this week', 'today'));
      return { text: 'done', tokensUsed: 10, cachedTokens: 0 } as unknown as DesktopProviderTurnOutput;
    }, { stateDir, root: () => root, previewUrl: () => 'http://localhost:3000', browser: async () => proof(bad('CONTRAST')) });
    const out = await run({ prompt: 'restyle the page', base: { root, tree: git('rev-parse', 'HEAD^{tree}'), overlapped: () => false, settle: () => undefined } } as DesktopProviderTurnInput);
    expect(n).toBe(2);
    expect(out.text).toMatch(/^done\n\n.*1 problem left.*usage limit reached/s);
    expect(readFileSync(join(root, 'app/page.tsx'), 'utf8')).toContain('today');
  });

  it('compares with a copy in memory outside git', async () => {
    const answers = [proof(bad('CONTRAST')), proof()];
    const prompts: string[] = [];
    const slow = withDesignCheck(async (input) => {
      await new Promise((r) => setTimeout(r, 60));
      input.onTool?.({ id: 'e', name: 'Edit', target: 'app/page.tsx' });
      put('app/page.tsx', PAGE.replace('this week', `on ${answers.length}`));
      prompts.push(input.prompt);
      return { text: 'ok', tokensUsed: 1, cachedTokens: 0 } as unknown as DesktopProviderTurnOutput;
    }, { stateDir, root: () => root, previewUrl: () => 'http://localhost:3000', browser: async () => answers.shift()! });
    await slow({ prompt: 'restyle the page' } as DesktopProviderTurnInput);
    expect(prompts).toHaveLength(2);
  });

  it('stops at once when the user stops', async () => {
    commit();
    const stop = new AbortController();
    const m = model({ browser: async () => { stop.abort(); return proof(bad('CONTRAST')); } });
    await expect(m.send({ signal: stop.signal })).rejects.toThrow();
    expect(m.prompts).toHaveLength(1);
  });

  it('asks for a second look only at a page made in this turn', async () => {
    rmSync(join(root, 'app/page.tsx'));
    commit();
    const looked: string[] = [];
    const answers = ['{"problems":[{"where":"\\"Invoices due\\"","problem":"Nothing leads the eye","fix":"Set it at 64px"}]}'];
    const critic = async () => ({ by: 'Claude', look: async (_p: readonly string[], prompt: string) => { looked.push(prompt); return answers.shift()!; } });
    const m = model({ browser: async () => proof(), critic });
    await m.send();
    expect(looked).toHaveLength(1);
    expect(m.prompts[1]!.prompt).toContain('Nothing leads the eye');
    git('add', '-A'); git('commit', '-qm', 'page');
    const again = model({ browser: async () => proof(), critic });
    await again.send();
    expect(looked).toHaveLength(1);
  });

  it('never says SHIP about a page nobody could open, or only half looked at', async () => {
    commit();
    const saved = () => { const all = join(stateDir, 'design-checks'); return JSON.parse(readFileSync(join(all, readdirSync(all).sort().at(-1)!, 'ui-proof-bundle.json'), 'utf8')) as { verdict: string }; };
    const cases: [Partial<DesignCheckOptions>, string, RegExp | null][] = [
      [{ browser: async () => ({ ...proof(), verdict: 'NO_SHIP', code: 'LOAD_FAILED', error: 'Nothing answers at http://localhost:3000.' }) }, 'UNMEASURED', /unchecked.*Nothing answers/],
      [{ browser: async () => null }, 'UNMEASURED', /unchecked/],
      [{ browser: async () => ({ ...proof(), incomplete: ['the phone (the time was up)'] }) }, 'UNMEASURED', /the phone/],
      // Nothing was tried here, and the step already says how to have it measured.
      [{ previewUrl: () => null }, 'UNMEASURED', null],
      [{ browser: async () => proof() }, 'SHIP', null],
    ];
    for (const [opts, verdict, note] of cases) {
      const m = model(opts);
      const out = await m.send();
      expect(saved().verdict).toBe(verdict);
      expect(m.prompts).toHaveLength(1);
      if (note) expect(out.text).toMatch(note); else expect(out.text).toBe('turn 1');
      expect(m.checks()[0]!.summary).toBe(verdict === 'SHIP' ? 'Nothing to fix' : 'Nothing to fix, page not fully measured');
      git('checkout', '-q', '.');
    }
  });

  it('finds the address of a changed page', () => {
    expect(routesOf(['app/(shop)/orders/page.tsx', 'src/pages/about.astro', 'src/routes/team/+page.svelte'])).toEqual(['/orders', '/about', '/team']);
    expect(routesOf(['app/[id]/page.tsx', 'src/Card.tsx'])).toEqual(['/']);
  });
});

describe('the design rules before a turn', () => {
  it('goes only with requests about how something looks', () => {
    expect(designContract({ request: 'restyle the landing page', root, stateDir })?.guidance).toContain('## Design rules');
    expect(designContract({ request: 'fix the failing database test', root, stateDir })).toBeNull();
    setDesignCheck(stateDir, false);
    expect(designContract({ request: 'restyle the landing page', root, stateDir })).toBeNull();
  });

  it('tells a model that runs elsewhere nothing about this or other projects', () => {
    put('src/components/LedgerRow.tsx', 'export function LedgerRow() { return <tr />; }\n');
    const text = designContract({ request: 'restyle the landing page', root, stateDir, withoutProject: true })!.guidance;
    expect(text).not.toMatch(/LedgerRow|project\/|SkimpCode checks/);
  });

  it('stages a page that has to be remembered, and keeps a tool a tool', () => {
    const look = (request: string) => /^Look: (.*)\.$/m.exec(designContract({ request, root, stateDir })!.guidance)![1];
    for (const ask of ['build a landing page for a watch', 'make a website for my AI agents startup', 'design a portfolio site']) expect(look(ask)).toBe('Cinematic Stage');
    expect(look('build a dashboard page for the brand team')).toBe('Obsidian Glass');
    const starter = join(__dirname, '../electron/design-starter');
    const guide = (request: string) => designContract({ request, root: starter, stateDir })!.guidance;
    expect(guide('make a landing page for a watch')).toMatch(/already has a design system[\s\S]*Look: Cinematic Stage/);
    expect(guide('make a dashboard page')).not.toContain('Look:');
    expect(look('build a promo code form page')).toBe('Swiss Editorial');
    expect(look('design a simple landing page')).toBe('Swiss Editorial');
    expect(look('build a timer page')).toBe('Tactile Hardware');
  });

  it('gives two projects in a row different layouts, and remembers what keeps going wrong', () => {
    const layoutOf = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), '{"dependencies":{"react":"19.0.0"}}');
      return /Layout: (.*)/.exec(designContract({ request: 'design a landing page', root: dir, stateDir })!.guidance)![1];
    };
    const layouts = [1, 2, 3, 4].map((n) => layoutOf(join(tmp, `p${n}`)));
    expect(new Set(layouts).size).toBe(4);
    for (let i = 0; i < 3; i++) countRepairs(stateDir, ['TEXT_CONTRAST']);
    expect(designContract({ request: 'design a landing page', root, stateDir })!.guidance).toContain('text contrast');
  });
});
