/**
 * A project's own checks on what an agent made: in the background, at night or in a chat (shared/project-checks.mjs).
 * They run the code of the project, so they run once the user allowed that for it.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { loadAndVerifyRepoAmendmentReceipts, loadRepoTrustRoot, mintOwnerAmendmentReceipt, verifyOwnerAmendmentReceipt, watchRepoApprovalsDebounced, writeOwnerAmendmentToRepo } from '../packages/shipgate-verify/src/owner-amendments.mjs';
import { printable } from '../shared/lifecycle-hooks.mjs';
import { clipOutput, firstFailure, runTree } from '../shared/process-tree.mjs';
import type { GateRun } from '../shared/agent-rules-gate.mjs';
import type { CommitCall } from '../shared/agent-rules.mjs';
import { changedText, checkChange, currentCommit, currentTree, plannedChecks, projectTop, stagedTree, type CheckResult, type Verdict } from '../shared/project-checks.mjs';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';
import { failureText } from '../shared/test-failures.mjs';
import type { TouchOwner } from './owner-touch.js';
import type { AskUser } from './workspace-hooks.js';

export interface AgentCheck {
  readonly verdict: Verdict | 'running';
  /** The outcome in a sentence. While it runs: what it is doing. */
  readonly reason: string;
  /** With the output of those that say something about the work. */
  readonly checks: readonly CheckResult[];
  /** The git tree this is about. */
  readonly candidate?: string;
}

export interface ProjectChecks {
  readonly commands: readonly string[];
  readonly allowed: boolean;
  /** Why they cannot be found, or ''. */
  readonly problem: string;
}

/** Characters of output kept from each check. It is stored, sent to the window, and read by an agent. */
const OUTPUT = 6_000;
/** Tries an agent gets to fix what its work broke. */
const MAX_REPAIRS = 2;

/** Whether the checks of a project may run, by its real path. Not there: the user was not asked yet. */
const answersFile = (stateDir: string) => join(stateDir, 'project-checks.json');
const answers = (stateDir: string) => readSaved<Record<string, boolean>>(answersFile(stateDir), 'answers about checking projects') ?? {};
/** A window has the path a project was opened by, and the tools of an agent the real one. */
const realPath = (root: string) => (existsSync(root) ? realpathSync(root) : root);
const answerFor = (stateDir: string, root: string): boolean | undefined => answers(stateDir)[realPath(root)];
export const checksAllowed = (stateDir: string, root: string) => answerFor(stateDir, root) === true;

export async function projectChecks(stateDir: string, root: string): Promise<ProjectChecks> {
  const allowed = checksAllowed(stateDir, root);
  try {
    return { commands: (await plannedChecks(root)).map((c) => c.command), allowed, problem: '' };
  } catch (e) {
    return { commands: [], allowed, problem: (e as Error).message };
  }
}

/**
 * Lets the checks of a project run, or no longer. A yes is for the project and not for these exact commands: what they run
 * is its test files, which change all the time. `work` is a version that may bring the first checks a project has.
 */
export async function allowChecks(stateDir: string, root: string, on: boolean, ask: AskUser, work?: string): Promise<boolean> {
  if (on && !checksAllowed(stateDir, root)) {
    let found = await plannedChecks(root);
    if (!found.length && work) found = await plannedChecks(root, work);
    if (!found.length) throw new Error('This project has no checks to run. Add a typecheck, lint, test or build script to package.json.');
    on = (await ask({
      type: 'warning',
      message: `Let SkimpCode check the work of agents in ${basename(root)}?`,
      detail: [
        'SkimpCode runs these on what agents change here, in a copy of the project and without internet:',
        found.map((c) => printable(c.runs ? `${c.command}: ${c.runs}` : c.command).slice(0, 200)).join('\n'),
        'A background agent or Night Shift gets two tries to fix what it broke.',
        'They run the code of the project, with what agents wrote in it. Allow them only if you trust that code.',
      ].join('\n\n'),
      buttons: ['Allow', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })).response === 0;
  }
  writeSaved(answersFile(stateDir), { ...answers(stateDir), [realPath(root)]: on });
  return on;
}

interface Work {
  readonly root: string;
  readonly base: string;
  readonly signal: AbortSignal;
  /** Gets every step, and the result last. Nothing, when it was stopped. */
  readonly show: (check?: AgentCheck) => void;
  /** The work is there to fix a failure, so something has to fail without it. */
  readonly fixes?: boolean;
}

/** Checks one version of an agent's work, a commit or tree. */
export async function checkWork({ root, base, signal, show, fixes }: Work, candidate: string): Promise<AgentCheck | undefined> {
  const step = (reason: string) => show({ verdict: 'running', reason, checks: [] });
  let result: AgentCheck | undefined;
  step('Waiting to check the work');
  try {
    const report = await checkChange({ root, base, candidate, signal, onProgress: step, ...(fixes ? { fixes } : {}) });
    const checks = report.checks.map(({ output, baselineOutput, ...c }) => {
      // What failed before too is only there to be recognized: by the names of the tests, or else by both outputs.
      const before = c.status === 'already-broken';
      if (!output || ['passed', 'fixed'].includes(c.status) || (before && c.failures)) return c;
      return { ...c, output: clipOutput(output, before ? OUTPUT / 2 : OUTPUT), ...(baselineOutput ? { baselineOutput: clipOutput(baselineOutput, OUTPUT / 2) } : {}) };
    });
    result = { verdict: report.verdict, reason: report.reason, checks, candidate: report.candidate };
  } catch (e) {
    if (!signal.aborted) result = { verdict: 'blocked', reason: (e as Error).message, checks: [] };
  }
  show(result);
  return result;
}

/** What the checks say about the work, for the agent that made it or the one that has to fix it. */
export const findings = ({ verdict, reason, checks }: AgentCheck) => verdict === 'blocked' ? reason : [
  `SkimpCode ran the project's own checks on a copy. ${reason}`,
  // The strip under a reply reads these too (src/workspace-product/v4/turn-proof.tsx).
  ...(checks.length ? [checks.map((c) => `${c.kind}: ${c.status} (${c.command})`).join('\n')] : []),
  ...checks.map((c) => ({ ...c, output: c.status === 'broken' || verdict !== 'fail' ? c.output : undefined })).filter((c) => c.failures || c.output).map((c) => [
    `$ ${c.command}`,
    ...(c.failures ? [failureText(c.failures)] : []),
    ...(c.output ? [c.output] : []),
    ...(c.output && c.baselineOutput ? [`\nIt fails without the change too:\n${c.baselineOutput}`] : []),
  ].join('\n')),
  ...(verdict === 'fail' ? ['Fix the code so that they pass, and keep what the task asked for. Change a test only if the task itself asks for other behavior, and say so in your reply.'] : []),
].join('\n\n');

/** Checks what an agent made while it can still fix it: work that breaks something goes back, with what the check said. */
export async function settleChecks(work: Work & {
  readonly task: string;
  /** What the agent has made so far, as a git tree. */
  readonly snapshot: () => Promise<string>;
  /** One more turn of the agent. Throws when it ended in an error. */
  readonly repair: (prompt: string) => Promise<void>;
  readonly note: (line: string) => void;
}): Promise<void> {
  let last: AgentCheck | undefined;
  for (let repairs = 0; ; repairs++) {
    const tree = await work.snapshot();
    if (tree === last?.candidate) return; // It changed nothing, so the answer stays the same.
    last = await checkWork(work, tree);
    if (last?.verdict !== 'fail' || repairs >= MAX_REPAIRS) return;
    work.note(`Checks: ${last.reason} Sent back to the agent.`);
    try {
      await work.repair(`An agent worked on this task, and its changes are in this folder:\n\n${work.task}\n\n${findings(last)}`);
    } catch (e) {
      if (work.signal.aborted) return work.show(undefined);
      work.note(`Checks: the agent could not go on. ${(e as Error).message}`);
      repairs = MAX_REPAIRS; // What it did change still gets a result.
    }
  }
}

/** What packages/workspace-host/src/rule-prover.mjs says about the rules above one function. */
interface RuleResult {
  readonly path: string;
  readonly name: string;
  readonly line: number;
  readonly status: 'proven' | 'broken' | 'already-broken' | 'not-proven';
  readonly detail: string;
  /** The change makes its rules weaker, or takes them away, and the user has not agreed to that. */
  readonly weaker?: { readonly key: string; readonly was: readonly string[]; readonly is: readonly string[] };
}

/** Rules that a change makes weaker, or takes away. */
type WeakerRules = Required<Pick<RuleResult, 'path' | 'name' | 'weaker'>>;

const SOURCE = /\.[cm]?[jt]sx?$/i;
// ponytail: one limit for all functions together, and past it none gets an answer. Print each as it comes if that happens.
const PROOF_MS = 5 * 60_000;

interface Prover { readonly prover: string | undefined; readonly solvers: string | undefined }

export interface RuleProofSummary {
  readonly proven: number;
  readonly broken: readonly string[];
  readonly weaker: readonly string[];
  readonly error?: string;
}

/** Proves `@requires` / `@ensures` rules on files changed between `base` and `candidate` using Z3/cvc5. */
export async function proveRuleChanges({ prover, solvers, root, base, candidate, signal }: Prover & {
  readonly root: string;
  readonly base: string;
  readonly candidate: string;
  readonly signal?: AbortSignal;
}): Promise<RuleProofSummary> {
  const changed = await changedText(root, base, candidate, SOURCE).catch(() => [] as Awaited<ReturnType<typeof changedText>>);
  const files = changed.filter((f) => `${f.before}${f.after}`.includes('@ensures'));
  if (!files.length) return { proven: 0, broken: [], weaker: [] };
  let results: readonly RuleResult[];
  try {
    results = await runProver<RuleResult>({ prover, solvers }, [], files.map((f) => ({ ...f, approved: [] })), signal);
  } catch (e) {
    return { proven: 0, broken: [], weaker: [], error: (e as Error).message };
  }
  const proven = results.filter((r) => r.status === 'proven').length;
  const broken = results.filter((r) => r.status === 'broken').map((r) => `${r.path}:${r.line} ${r.name}: ${r.detail}`.trim());
  const weaker = results.filter((r) => r.weaker).map((r) => `${r.path}:${r.line} ${r.name}: rule was weakened or removed (was: ${r.weaker!.was.join('; ')}; now: ${r.weaker!.is.join('; ') || 'none'})`);
  return { proven, broken, weaker };
}

/** Runs the prover on these files. With `--weaker` it only says which rules got weaker, and uses no solver. */
async function runProver<T>({ prover, solvers }: Prover, args: readonly string[], files: readonly object[], signal?: AbortSignal): Promise<readonly T[]> {
  if (!prover || !existsSync(prover)) throw new Error('This version of SkimpCode has no prover.');
  const run = await runTree(process.execPath, [prover, ...args], {
    input: JSON.stringify(files), signal, timeoutMs: PROOF_MS, stopRest: true,
    env: {
      ...Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'Z3_PATH', 'CVC5_PATH'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
      ...Object.fromEntries([['Z3_PATH', 'z3'], ['CVC5_PATH', 'cvc5']].flatMap(([name, file]) => (
        solvers && !process.env[name!] && existsSync(join(solvers, file!)) ? [[name, join(solvers, file!)]] : []))),
      ELECTRON_RUN_AS_NODE: '1', NODE_NO_WARNINGS: '1',
    },
  });
  if (!run.ok) throw new Error(run.timedOut ? 'It took too long.' : run.output.trim().split('\n').at(-1) || 'The prover ended early.');
  return JSON.parse(run.output) as T[];
}

/**
 * The rules above the functions that a change touched. `text` is for the agent, and empty when there are none.
 * Only Agent SKIM1.0 has them proven (`prove`). Another agent hears that nobody did. `hold`: all of them are proven.
 * `start` is the commit its turn began at: what it committed since does not count as rules that were there, and neither
 * does an older version it asks to be compared with. `answer` is what the user said about a weaker rule.
 */
async function ruleCheck({ prover, solvers, prove, root, base, start, tree, signal, answer }: {
  readonly prover: string | undefined; readonly solvers: string | undefined; readonly prove: boolean; readonly root: string; readonly base: string; readonly start: string | undefined;
  readonly tree: string; readonly signal: AbortSignal; readonly answer: (path: string, key: string) => boolean | undefined;
}, approved: Readonly<Record<string, readonly string[]>> = {}): Promise<{ readonly broken: readonly RuleResult[]; readonly hold: boolean; readonly text: string; readonly weaker?: readonly RuleResult[] }> {
  const since = start ? await changedText(root, start, tree, SOURCE).catch(() => []) : []; // It can ask about another repository.
  const files = [...since, ...(await changedText(root, base, tree, SOURCE)).filter((f) => !since.some((s) => s.path === f.path))]
    .filter((f) => `${f.before}${f.after}`.includes('@ensures'));
  if (!files.length) return { broken: [], hold: true, text: '' };
  if (!prove) return { broken: [], hold: false, text: 'The files you changed have rules above functions (@requires, @ensures). They were not proven: only Agent SKIM1.0 does that. Do not call them proven.' };
  let results: readonly RuleResult[];
  try {
    results = await runProver<RuleResult>({ prover, solvers }, [], files.map((f) => ({ ...f, approved: approved[f.path] ?? [] })), signal);
  } catch (e) {
    return { broken: [], hold: false, text: `The rules above functions were not checked, so do not call them proven. ${(e as Error).message}` };
  }
  if (!results.length) return { broken: [], hold: true, text: '' };
  const agreed = results.filter((r) => r.weaker && answer(r.path, r.weaker.key));
  if (agreed.length) {
    // Held to the new rules now. It cannot come back here for these: the prover no longer calls them weaker.
    const more = { ...approved };
    for (const r of agreed) more[r.path] = [...(more[r.path] ?? []), r.weaker!.key];
    return ruleCheck({ prover, solvers, prove, root, base, start, tree, signal, answer }, more);
  }
  const refused = results.filter((r) => r.weaker && answer(r.path, r.weaker.key) === false);
  const broken = results.filter((r) => r.status === 'broken');
  return {
    broken,
    weaker: results.filter((r) => r.weaker && answer(r.path, r.weaker.key) === undefined),
    hold: results.every((r) => r.status === 'proven'),
    text: [
      'SkimpCode checked the rules above the functions you changed. Only `proven` is a proof, for every whole number they allow: do not call the others proven.',
      results.map((r) => `rule: ${r.status} (${r.path}:${r.line} ${r.name}) ${r.detail}`.trim()).join('\n'),
      ...(refused.length ? [`The user did not agree to weaker rules for ${refused.map((r) => r.name).join(', ')}. Put back the rules as they were.`] : []),
      ...(broken.length ? ['Fix the code so that every rule holds, and check again: the tests run after that. Change a rule only if the task itself asks for other behavior, and say so in your reply.'] : []),
    ].join('\n\n'),
  };
}

/** Notes on failed approaches are not in this build. */
const remember = async (..._what: readonly unknown[]): Promise<string> => '';
/** How long an agent in a chat waits for one answer. Some give up on a tool after a minute. */
const ANSWER_MS = 45_000;
/** A check that nobody asked about for this long ends: its agent went on without it. */
const FORGOTTEN_MS = 60_000;
const NOT_ALLOWED = 'The user has not allowed SkimpCode to run the checks of this project. They can do that in Background agents. Go on without them, and say that your work was not checked.';
const NOT_ANSWERED = 'The user has not answered yet whether SkimpCode may run the checks of this project. Do not wait for that: go on, and say that your work was not checked and that they can have it checked once they allowed it.';
const RULES_NOT_ANSWERED = 'This change makes rules above functions weaker, and the user has not answered yet whether that is right. Do not wait for that: go on, and say in your reply which rules you want to change and why. Until they agree, the old rules count.';
/** How long a commit waits for the user, less than the agent's own hook does. The question stays, and counts for the next try. */
const WAIT_MS = 10 * 60_000;
const quoted = (rules: readonly string[]) => rules.map((r) => printable(r)).join('\n') || 'No rules';
const bothVersions = ({ weaker }: WeakerRules) => `Now:\n${quoted(weaker.was)}\n\nAfter this change:\n${quoted(weaker.is)}`;
const namesOf = (weaker: readonly WeakerRules[]) => [...new Set(weaker.map((r) => printable(r.name)))].join(', ').slice(0, 300);
const notDone = (step: string) => `Not done yet (${step}). Call islx_check again to keep waiting.`;

interface ChatCheck {
  /** What to tell the agent while there is no outcome. */
  readonly meanwhile: () => string;
  /** What to tell the agent, and the version of the files that is about. */
  readonly outcome: Promise<{ readonly text: string; readonly tree?: string }>;
  readonly stop: AbortController;
  forget?: ReturnType<typeof setTimeout>;
}

/**
 * The checks for an agent in a chat that asks for them: on everything since `base`, by default what is not committed yet.
 * They can take longer than an agent waits for an answer, so they go on while it asks again. For Agent SKIM1.0
 * the rules above functions go first: that takes seconds, and work that breaks one goes back at once.
 */
export function chatChecks(stateDir: string, ask: AskUser, { answerMs = ANSWER_MS, forgottenMs = FORGOTTEN_MS, waitMs = WAIT_MS, prover, solvers, touch = async () => true, ownerKeyPath }: { answerMs?: number; forgottenMs?: number; waitMs?: number; prover?: string; /** The folder with the app's own Z3 and cvc5. */ solvers?: string; touch?: TouchOwner; /** Ed25519 owner private key PEM used to sign `.shipgate/approvals.json` receipts after Touch ID. */ ownerKeyPath?: string } = {}) {
  const keyFile = ownerKeyPath ?? join(stateDir, 'shipgate-owner-key.pem');
  const watchers = new Map<string, { close(): void }>();
  const writeShipGateReceipt = async (top: string, r: WeakerRules, expectedTree: string | null) => {
    try {
      // Guard against rapid branch switches (`git checkout` / `git rebase`) while Touch ID prompt was open:
      // never overwrite `.shipgate/approvals.json` on a working tree the owner did not inspect!
      if (expectedTree && await currentTree(top).catch(() => null) !== expectedTree) return false;
      const trustRoot = loadRepoTrustRoot(top);
      if (!trustRoot || !existsSync(keyFile)) return true;
      const headTree = await currentCommit(top, 'HEAD^{tree}').catch(() => 'working-tree');
      const receipt = mintOwnerAmendmentReceipt({
        path: r.path,
        functionName: r.name,
        weaker: r.weaker,
        repoRoot: top,
        commitTreeHash: headTree,
        biometricVerified: true,
        privateKeyPem: readFileSync(keyFile, 'utf8'),
      });
      if (verifyOwnerAmendmentReceipt(receipt, { trustRoot, repoRoot: top }).valid) {
        if (expectedTree && await currentTree(top).catch(() => null) !== expectedTree) return false;
        writeOwnerAmendmentToRepo(top, receipt, { trustRoot });
      }
      return true;
    } catch (e) {
      console.warn(`[rules] ${(e as Error).message}`);
      return true;
    }
  };
  const running = new Map<string, ChatCheck>();
  /** The questions on the screen: one for a project, however many chats wait for it. */
  const questions = new Map<string, Promise<boolean>>();
  const question = (root: string) => {
    const asked = questions.get(root)
      ?? currentTree(root).then((work) => allowChecks(stateDir, root, true, ask, work)).finally(() => questions.delete(root));
    questions.set(root, asked);
    return asked;
  };

  /** The commit a chat's turn began at in each repository, by its top folder. */
  const starts = new Map<string, Promise<Readonly<Record<string, string>>>>();
  /** What the user said about each weaker rule in a project, until SkimpCode quits, and the questions still open. */
  const agreed = new Map<string, boolean>();
  const agreeing = new Map<string, Promise<void>>();
  let lastQuestion: Promise<unknown> = Promise.resolve();
  const idOf = (top: string, path: string, key: string) => JSON.stringify([top, path, key]);
  const clearRepoSessionCache = (top: string) => {
    const prefix = `["${top.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}",`;
    for (const [k, v] of agreed.entries()) {
      // Only clear positive approvals on branch/spec switches; explicit denials stay denied unless re-asked.
      if (v === true && k.startsWith(prefix) && existsSync(join(top, '.shipgate', 'trust-root.json'))) {
        agreed.delete(k);
      }
    }
  };
  const ensureWatcher = (top: string) => {
    if (watchers.has(top) || !existsSync(join(top, '.shipgate'))) return;
    watchers.set(top, watchRepoApprovalsDebounced(top, () => clearRepoSessionCache(top)));
  };
  const answerOf = (top: string, path: string, key: string): boolean | undefined => {
    ensureWatcher(top);
    const id = idOf(top, path, key);
    try {
      const trustRoot = loadRepoTrustRoot(top);
      if (trustRoot) {
        const verified = loadAndVerifyRepoAmendmentReceipts(top, { trustRoot });
        if (verified.hasConflict) {
          if (agreed.get(id) === true) agreed.delete(id);
          return agreed.get(id);
        }
        if (verified.approvedByPath[path]?.includes(key)) {
          return true;
        }
        // If disk `.shipgate/approvals.json` exists or rejected a stale/drifted receipt, never fall back to stale `true`
        if (existsSync(keyFile)) {
          if (agreed.get(id) === true) agreed.delete(id);
          return agreed.get(id);
        }
      }
    } catch {
      // Invalid or untrusted repo receipts grant no approval.
    }
    return agreed.get(id);
  };
  const agree = (top: string, r: WeakerRules) => {
    const id = idOf(top, r.path, r.weaker.key);
    const open = agreeing.get(id);
    if (open) return open;
    // ponytail: one question and one touch for each function, so that all of its rules are in view.
    const asked = lastQuestion.then(async () => {
      const treeAtPrompt = await currentTree(top).catch(() => null);
      const { response } = await ask({
        type: 'warning',
        message: `Let this change weaken the rules of ${printable(r.name)}?`,
        detail: `${basename(top)} · ${printable(r.path)}\n\n${bothVersions(r)}\n\nThe code is then only held to the new rules.`,
        buttons: ['Allow', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      const ok = response === 0 && await touch(`weaken the rules of ${printable(r.name).slice(0, 80)}`);
      if (!ok) {
        agreed.set(id, false);
        return;
      }
      if (await writeShipGateReceipt(top, r, treeAtPrompt)) {
        agreed.set(id, true);
      }
    }).catch((e: unknown) => console.warn(`[rules] ${(e as Error).message}`)).finally(() => agreeing.delete(id));
    agreeing.set(id, asked);
    lastQuestion = asked;
    return asked;
  };

  /** The rules that got weaker between two versions, without those the user agreed to. */
  const weakerIn = async (top: string, bases: readonly string[], candidates: readonly (string | null)[]) => {
    const found = new Map<string, WeakerRules>();
    for (const base of new Set(bases)) {
      for (const candidate of new Set(candidates)) {
        const files = candidate ? (await changedText(top, base, candidate, SOURCE)).filter((f) => `${f.before}${f.after}`.includes('@ensures')) : [];
        if (!files.some((f) => f.before.includes('@ensures'))) continue;
        for (const r of await runProver<WeakerRules>({ prover, solvers }, ['--weaker'], files)) {
          const id = idOf(top, r.path, r.weaker.key);
          if (answerOf(top, r.path, r.weaker.key) !== true) found.set(id, r);
        }
      }
    }
    return [...found.values()];
  };
  /** Asks about those, and returns the ones without a yes. A no counts until SkimpCode quits, unless `again`. */
  const settle = async (top: string, weaker: readonly WeakerRules[], again = false) => {
    const answer = (r: WeakerRules) => answerOf(top, r.path, r.weaker.key);
    const open = weaker.filter((r) => again || answer(r) === undefined);
    if (open.length) await Promise.race([Promise.all(open.map((r) => agree(top, r))), delay(waitMs, undefined, { ref: false })]);
    return weaker.filter((r) => answer(r) !== true);
  };
  /** What a commit is compared with when no turn says so. An amended one replaces a commit, so the one below that counts too. */
  const parents = async (top: string, amend: boolean) =>
    (await Promise.all(['HEAD', ...(amend ? ['HEAD~1'] : [])].map((rev) => currentCommit(top, rev).catch(() => '')))).filter(Boolean);

  const start = (chat: string, root: string, base: string, prove: boolean): ChatCheck => {
    const stop = new AbortController();
    let meanwhile = notDone('Starting');
    const outcome = (async () => {
      if (answerFor(stateDir, root) === undefined) {
        meanwhile = NOT_ANSWERED;
        await question(root);
      }
      if (!checksAllowed(stateDir, root)) return { text: NOT_ALLOWED };
      const [top, tree] = [await projectTop(root), await currentTree(root)];
      if (prove) meanwhile = notDone('Proving rules');
      const proof = async () => ruleCheck({
        prover, solvers, prove, root, base, start: (await starts.get(chat))?.[top], tree, signal: stop.signal, answer: (path, key) => answerOf(top, path, key),
      });
      let rules = await proof();
      if (rules.weaker?.length) {
        meanwhile = RULES_NOT_ANSWERED;
        await Promise.all(rules.weaker.map((r) => agree(top, { ...r, weaker: r.weaker! })));
        meanwhile = notDone('Proving rules');
        rules = await proof();
      }
      if (rules.broken.length) {
        const before = await remember(stateDir, root, base, tree, rules.broken.map((r) => ({ failure: r.detail, place: `${r.path} ${r.name}` })));
        return { text: [rules.text, before].filter(Boolean).join('\n\n'), tree };
      }
      const show = (check?: AgentCheck) => { if (check?.verdict === 'running') meanwhile = notDone(check.reason); };
      const check = await checkWork({ root, base, signal: stop.signal, show }, tree);
      if (!check) return { text: 'Stopped.' };
      const failures = check.checks.filter((c) => c.status === 'broken').map((c) => ({ failure: `${c.command}: ${firstFailure(c.output ?? '')}` }));
      const before = prove && (failures.length || (check.verdict === 'pass' && rules.hold)) ? await remember(stateDir, root, base, tree, failures) : '';
      return { text: [findings(check), rules.text, before].filter(Boolean).join('\n\n'), tree };
    })();
    return { meanwhile: () => meanwhile, outcome, stop };
  };

  /** `agent` aborts when the one that asked is gone. `prove` is for Agent SKIM1.0: rules above functions too. */
  const check = async (chat: string, root: string, base = 'HEAD', agent: AbortSignal, prove = false): Promise<string> => {
    const key = JSON.stringify([chat, root, base, prove]);
    const mine = running.get(key) ?? start(chat, root, base, prove);
    running.set(key, mine);
    clearTimeout(mine.forget);
    const end = () => { mine.stop.abort(); running.delete(key); };
    agent.addEventListener('abort', end, { once: true });
    const done = await Promise.race([mine.outcome.then(() => true, () => true), delay(answerMs, false, { ref: false })]);
    agent.removeEventListener('abort', end);
    if (!done) {
      mine.forget = setTimeout(end, forgottenMs);
      return mine.meanwhile();
    }
    running.delete(key);
    const { text, tree } = await mine.outcome;
    return tree && tree !== await currentTree(root) ? `${text}\n\nThe files have changed since. Ask again to have them checked as they are now.` : text;
  };
  return Object.assign(check, {
    /**
     * Call it before a turn of any agent starts. While a rule is weaker than at the start of an earlier turn, and the user
     * has not agreed to that, that start stays: another message does not make it fine.
     */
    turn: (chat: string, root: string) => {
      const earlier = starts.get(chat);
      const now = Promise.all([projectTop(root), currentCommit(root)]).catch(() => null);
      const known = (async () => {
        const [before, at] = [await earlier ?? {}, await now];
        if (!at) return before;
        const [top, head] = at;
        const from = before[top];
        const keep = from && from !== head && await currentTree(top).then((tree) => weakerIn(top, [from], [head, tree])).then((w) => w.length > 0, () => true);
        return keep ? before : { ...before, [top]: head };
      })();
      starts.set(chat, known);
      return Promise.all([known, now]).then(([k, at]) => (at ? k[at[0]] : undefined));
    },

    /** Call it when a turn ended. Asks about rules that got weaker in it, whoever committed them and however. */
    ended: async (chat: string, root: string) => {
      try {
        const top = await projectTop(root).catch(() => null);
        if (!top) return;
        const from = (await starts.get(chat))?.[top];
        await settle(top, await weakerIn(top, from ? [from] : await parents(top, false), ['HEAD', await currentTree(top)]));
      } catch (e) {
        console.warn(`[rules] ${(e as Error).message}`);
      }
    },

    /**
     * Why an agent may not make this commit, or ''. It looks at what is staged and at the files as they are: the command
     * may stage more before it commits, and what is only on disk is asked about at the end of the turn anyway.
     */
    committing: async (run: GateRun, { dir, amend }: CommitCall): Promise<string> => {
      const top = await projectTop(dir ?? run.root).catch(() => projectTop(run.root)).catch(() => null);
      if (!top) return ''; // Not a repository: git says so itself.
      try {
        const from = run.conversationId ? (await starts.get(run.conversationId))?.[top] : undefined;
        const weaker = await weakerIn(top, from ? [from] : await parents(top, amend), [await stagedTree(top), await currentTree(top)]);
        const nobody = Boolean(run.alone || run.ownCopy);
        const left = nobody ? weaker : await settle(top, weaker);
        if (!left.length) return '';
        const refused = left.some((r) => agreed.get(idOf(top, r.path, r.weaker.key)) === false);
        const why = nobody ? 'nobody is there to agree to that' : refused ? 'the user did not agree to that' : 'the user has not answered yet whether that is right';
        return `Not committed. This makes the rules (@requires, @ensures) above ${namesOf(left)} weaker or takes them away, and ${why}. Put back the rules as they were, then commit. Do not try another way.${nobody ? '' : ' If the task needs other rules, say so in your reply: the user can commit them in the Git panel.'}`;
      } catch (e) {
        return `Not committed. The rules above functions could not be checked: ${(e as Error).message}`;
      }
    },

    /** Before the user's own commit in the app. Throws when they do not agree to what it does to the rules. An earlier no can become a yes. */
    commit: async (root: string, { all = false, amend = false }: { readonly all?: boolean; readonly amend?: boolean }) => {
      const top = await projectTop(root);
      const left = await settle(top, await weakerIn(top, await parents(top, amend), [await (all ? currentTree : stagedTree)(top)]), true);
      if (left.length) throw new Error(`Not committed: it would weaken the rules of ${namesOf(left)}, and you did not agree to that.`);
    },

    /**
     * Before a background agent's work is used. `confirm` asks whether to, and gets both versions of each weaker rule to
     * show; its yes then takes a touch as well.
     * ponytail: all of them in one question. Ask in parts when a change with dozens no longer fits the screen.
     */
    using: async (root: string, base: string, candidate: string, confirm: (warning: string) => Promise<boolean>) => {
      const top = await projectTop(root);
      const weaker = await weakerIn(top, [base], [candidate]);
      const warning = weaker.map((r) => `This weakens the rules of ${printable(r.name)} (${printable(r.path)}).\n\n${bothVersions(r)}\n\n`).join('');
      if (!await confirm(warning)) return false;
      if (weaker.length && !await touch(`weaken the rules of ${namesOf(weaker).slice(0, 80)}`)) return false;
      const candidateTree = await currentTree(top).catch(() => null);
      for (const r of weaker) {
        if (await writeShipGateReceipt(top, r, candidateTree)) {
          agreed.set(idOf(top, r.path, r.weaker.key), true);
        }
      }
      return true;
    },
    forget: (chat: string) => void starts.delete(chat),
  });
}
