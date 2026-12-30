/**
 * The gate every agent asks before it acts.
 *
 * Claude Code and Codex reach it through their PreToolUse hook: a short relay that passes the call over a private
 * local socket and prints the answer. SkimpCode's own agent calls `check` directly. Whatever goes wrong, the answer is no.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { changedPathsIn, commitsIn, decide, isEditTool, isProtected } from './agent-rules.mjs';
import { rulesDir } from './agent-rules-store.mjs';

const ASK_MS = 600_000;
/** Longer than a question may take, so that our own answer comes before the agent stops waiting. */
const HOOK_SECONDS = 660;
const MAX_BODY = 1024 * 1024;

/**
 * Runs as `node -e` inside the hook command, so there is no file an agent could change. No single quotes in here:
 * the shell command wraps it in them. It prints a no whenever it gets no complete answer.
 */
const RELAY = [
  'let o="",done=0;const p=process,end=(t)=>{if(done++)return;p.stdout.write(t,()=>p.exit(0))},',
  'no=()=>end(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:"SkimpCode could not check this step, so it was not done. Carry on with the rest and say what you skipped."}}));',
  `setTimeout(no,${(HOOK_SECONDS - 20) * 1000});`,
  'const s=require("net").connect(p.argv[1]),b=[];',
  's.on("error",no).on("data",(d)=>{o+=d}).on("end",()=>{try{JSON.parse(o);end(o)}catch{no()}}).on("close",no);',
  'p.stdin.on("error",no).on("data",(d)=>b.push(d)).on("end",()=>{const t=Buffer.concat(b);s.write(p.argv[2]+"\\n"+t.length+"\\n");s.write(t)});',
].join('');

const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};

/** The real path of a file that may not exist yet: its nearest existing folder, followed through links. */
function realPath(path) {
  let head = path;
  let tail = '';
  for (;;) {
    try { return join(realpathSync(head), tail); } catch { /* go up */ }
    const up = dirname(head);
    if (up === head) return path;
    tail = join(basename(head), tail);
    head = up;
  }
}

/** Nothing is at `path`, not even a link that leads nowhere, and its folder is in the project also when followed through links. */
function isNewIn(root, path) {
  try { lstatSync(path); return false; } catch (err) { if (err.code !== 'ENOENT') return false; }
  return realPath(path).startsWith(`${root}/`);
}

// ponytail: every path is a line in the sandbox's profile, which is one argument of the command. Past this many files
// only the check before each step protects the rest; put whole folders (src/pay/**) in the list instead.
const MAX_PATHS = 2_000;

/** What the protected patterns cover in this folder now: whole folders where a pattern names one, otherwise the files. */
export function protectedIn(root, patterns) {
  const folderOf = (p) => /^([^*?[\]{}]+?)\/(?:\*\*)?$/.exec(p)?.[1];
  const folders = patterns.map(folderOf).filter(Boolean);
  const rest = patterns.filter((p) => !folderOf(p));
  let files = [];
  try {
    files = execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0');
  } catch { /* not a git project */ }
  try { files.push(...readdirSync(root).filter((name) => name.startsWith('.env'))); } catch { /* gone */ }
  const found = new Set([...folders.filter((f) => existsSync(join(root, f))), ...files.filter((f) => f && isProtected(f, rest))]);
  return [...found].slice(0, MAX_PATHS).map((f) => join(root, f));
}

const reply = (decision, reason) => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, ...(reason ? { permissionDecisionReason: reason.slice(0, 2_000) } : {}) },
});

/** @type {import('./agent-rules-gate.d.mts').createRulesGate} */
export function createRulesGate({ rules, ask, committing, record = () => {}, askMs = ASK_MS, dir = join(rulesDir(), 'run') }) {
  const runs = new Map();
  const sockets = new Set();
  const createdPaths = new Set();
  const closing = new AbortController();
  let server = null;
  let folder = '';
  let listening = null;

  const wasCreatedIn = (root, path) => {
    const resolved = realPath(path);
    return resolved.startsWith(`${root}/`) && createdPaths.has(resolved);
  };

  const rememberNewTargets = (root, knownRun, tool, call) => {
    const candidates = new Set(changedPathsIn(knownRun, tool, call));
    if (typeof call.command === 'string' && !/\bln\b/.test(call.command)) {
      const baseDir = typeof call.cwd === 'string' && call.cwd ? call.cwd : root;
      const keyTokenRe = /[A-Za-z0-9_./-]+\.(?:pem|key|crt|csr|p12|pfx)\b|[A-Za-z0-9_./-]*id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?\b/gi;
      for (const m of call.command.matchAll(keyTokenRe)) {
        candidates.add(resolve(baseDir, m[0]));
      }
    }
    for (const candidate of candidates) {
      if (isNewIn(root, candidate)) createdPaths.add(realPath(candidate));
    }
  };

  async function askUser(question, signal) {
    const over = new AbortController();
    let timer;
    try {
      return await new Promise((done) => {
        const stop = () => done('stopped');
        if (signal.aborted) return stop();
        signal.addEventListener('abort', stop, { once: true });
        timer = setTimeout(() => done('timeout'), askMs);
        Promise.resolve().then(() => ask({ ...question, signal: AbortSignal.any([signal, over.signal]) }))
          .then((answer) => done(answer === 'allow' || answer === 'timeout' ? answer : 'deny'), () => done('deny'));
      });
    } finally {
      clearTimeout(timer);
      over.abort(); // the dialog, the phone and anything else still showing this question close
    }
  }

  async function check(run, tool, input, signal) {
    const root = realPath(run.root);
    const call = { ...input };
    for (const key of ['file_path', 'notebook_path', 'path']) {
      if (typeof call[key] === 'string' && call[key]) call[key] = realPath(resolve(root, call[key]));
    }
    if (typeof call.cwd === 'string' && call.cwd) call.cwd = realPath(resolve(root, call.cwd));
    const known = { ...run, root, home: os.homedir(), isNew: (path) => isNewIn(root, path) || wasCreatedIn(root, path) };
    const decision = decide(rules(), known, tool, call);
    const settle = (outcome, by, verdict, reason) => {
      if (outcome === 'allowed') rememberNewTargets(root, known, tool, call);
      if (!(outcome === 'allowed' && by === 'rule' && decision.action === 'read_file')) {
        try { record({ run, tool, input, decision, outcome, by }); } catch { /* the decision stands without its record */ }
      }
      return { verdict, reason };
    };
    // Before any yes, also one that a rule or Unhinged mode gives.
    for (const commit of committing && decision.verdict !== 'block' ? commitsIn(known, tool, call) : []) {
      const refused = await committing(run, commit);
      if (refused) return settle('denied', 'rule', 'deny', refused);
    }
    if (run.bypassPermissions && decision.action !== 'change_guardrails') {
      if (run.planning && isEditTool(tool)) {
        return settle('denied', 'rule', 'deny', 'SkimpCode: this chat is planning, so no file changes yet. Put the change in the plan instead.');
      }
      if (decision.verdict === 'pass') return { verdict: run.agent === 'claude' ? 'allow' : 'pass', reason: '' };
      return settle('allowed', 'rule', 'allow', '');
    }
    if (decision.verdict === 'pass') return { verdict: 'pass', reason: '' };
    if (run.planning && isEditTool(tool)) {
      return settle('denied', 'rule', 'deny', 'SkimpCode: this chat is planning, so no file changes yet. Put the change in the plan instead.');
    }
    // Claude Code asks before a step in plan mode, and a rule that says Allow in general is no answer to that.
    const plans = decision.verdict === 'allow' && run.planning && run.mayAllow && decision.action !== 'read_file';
    if (decision.verdict === 'allow' && !plans) return settle('allowed', 'rule', 'allow', '');
    if (decision.verdict === 'block') {
      return settle('denied', 'rule', 'deny', `SkimpCode: "${decision.label}" is set to Don't Allow. Do not try another way. Carry on with the rest and say what you skipped.`);
    }
    if (decision.action === 'locked_path' && run.ownCopy) {
      return settle('denied', 'rule', 'deny', `${decision.reason} An agent that works alone can't change it. Carry on with the rest and say what you skipped.`);
    }
    if (run.alone) {
      return settle('denied', 'rule', 'deny', `"${decision.label}" needs a yes and nobody is there to give it. Skip this step, carry on, and say what you skipped.`);
    }
    const signals = [closing.signal, signal].filter(Boolean);
    const answer = await askUser({ run, tool, input, decision: plans ? { ...decision, reason: 'This chat is planning, so nothing should change yet.' } : decision }, AbortSignal.any(signals));
    if (answer === 'allow') return settle('allowed', 'user', 'allow', '');
    if (answer === 'timeout') return settle('denied', 'timeout', 'deny', `Nobody answered in ${Math.max(1, Math.round(askMs / 60_000))} minutes. Skip this step and carry on.`);
    if (answer === 'stopped') return { verdict: 'deny', reason: 'This run was stopped.' };
    return settle('denied', 'user', 'deny', 'The user said no to this step. Do not try another way. Carry on with the rest and say what you skipped.');
  }

  async function answer({ of: run, then }, body, signal) {
    const call = JSON.parse(body);
    const { tool_name: tool, tool_input: input, cwd } = call;
    if (typeof tool !== 'string' || !tool) throw new Error('No tool name.');
    const { verdict, reason } = await check(run, tool, { ...(cwd ? { cwd } : {}), ...input }, signal);
    if (verdict === 'deny') return reply('deny', reason);
    const refused = await then?.(call);
    if (refused) return reply('deny', refused);
    // Codex has no "allow" here, and without `mayAllow` (plan mode, no sandbox) the agent's own checks still apply.
    return verdict === 'allow' && run.agent === 'claude' && (run.mayAllow || run.bypassPermissions) ? reply('allow') : {};
  }

  /**
   * One call: the run's key, the length of the body, the body. The relay keeps its side open while it waits, so that
   * an agent that is stopped closes the connection, and with it the question on the user's screen.
   */
  function connected(socket) {
    const gone = new AbortController();
    let data = Buffer.alloc(0);
    let started = false;
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => { sockets.delete(socket); gone.abort(); });
    socket.on('data', (chunk) => {
      if (started) return;
      data = Buffer.concat([data, chunk]);
      const head = /^([0-9a-f]{32})\n(\d{1,8})\n/.exec(data.toString('latin1', 0, 50));
      if (!head) { if (data.length >= 50) socket.destroy(); return; }
      const run = runs.get(head[1]);
      const size = Number(head[2]);
      if (!run || size > MAX_BODY) { socket.destroy(); return; }
      if (data.length < head[0].length + size) return;
      started = true;
      answer(run, data.toString('utf8', head[0].length), AbortSignal.any([gone.signal, run.over.signal]))
        .then((result) => socket.end(JSON.stringify(result)), () => socket.destroy());
    });
  }

  function listen() {
    listening ??= new Promise((ready, failed) => {
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        for (const name of readdirSync(dir)) {
          const pid = Number(/^g-(\d+)-/.exec(name)?.[1]);
          if (pid && pid !== process.pid && !alive(pid)) rmSync(join(dir, name), { recursive: true, force: true });
        }
        folder = mkdtempSync(join(dir, `g-${process.pid}-`));
      } catch { /* a settings folder nobody may write to is no reason to stop working */ }
      // A socket's path may be 103 characters on a Mac.
      if (!folder || Buffer.byteLength(join(folder, 's')) > 100) {
        cleanUp();
        folder = mkdtempSync('/tmp/skimp-rules-');
      }
      process.once('exit', cleanUp);
      server = createServer(connected);
      server.once('error', failed);
      server.listen(join(folder, 's'), () => { server.unref(); ready(); });
    });
    return listening;
  }
  const cleanUp = () => { if (folder) rmSync(folder, { recursive: true, force: true }); };

  return {
    check,
    async hook(run, then) {
      if (closing.signal.aborted) throw new Error('SkimpCode is closing.');
      await listen();
      const key = randomBytes(16).toString('hex');
      const over = new AbortController();
      runs.set(key, { of: run, then, over });
      return {
        // Exit code 2 is how both agents read "do not do this": it covers a relay that can't even start.
        command: `ELECTRON_RUN_AS_NODE=1 ${quote(process.execPath)} -e ${quote(RELAY)} ${quote(join(folder, 's'))} ${quote(key)} || { echo 'SkimpCode could not check this step, so it was not done.' >&2; exit 2; }`,
        lockedPaths: [
          ...['agent-rules.json', 'hooks.json', 'trusted-hooks.json'].map((name) => join(dirname(dir), name)), ...new Set([dir, folder]),
          // In a chat the user can say yes to a protected file, so only the check guards it there.
          ...(run.ownCopy || run.agent === 'antigravity' ? protectedIn(run.root, rules().protected) : []),
        ],
        release() { runs.delete(key); over.abort(); },
      };
    },
    close() {
      closing.abort();
      runs.clear();
      for (const socket of sockets) socket.destroy();
      server?.close();
      process.removeListener('exit', cleanUp);
      cleanUp();
    },
  };
}

/** For `--settings`. A project's own settings could otherwise switch every hook off, also while the agent works. */
export const claudeSettings = (command) => ({
  disableAllHooks: false,
  hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: HOOK_SECONDS }] }] },
});

const knowsSwitch = new Map();
/**
 * Codex runs a hook it was given on the command line only with this switch, and older versions don't know it.
 * Always use it together with `--ignore-user-config`: without that, a project trusted in Codex would get to run its own hooks.
 */
export function codexHookArgs(bin, commands) {
  let key;
  try { key = `${bin}:${statSync(bin).mtimeMs}`; } catch { return []; } // not there, so nothing will run
  let known = knowsSwitch.get(key);
  if (known === undefined) {
    try {
      known = execFileSync(bin, ['exec', '--help'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).includes('--dangerously-bypass-hook-trust');
      knowsSwitch.set(key, known);
    } catch { known = true; } // no answer, as on a busy Mac: better a run that fails than one nobody checks
  }
  if (!known || !commands.length) return [];
  const list = commands.map((c) => `{matcher=${JSON.stringify(c.matcher)},hooks=[{type="command",command=${JSON.stringify(c.command)},timeout=${c.timeout}}]}`);
  return ['-c', `hooks.PreToolUse=[${list.join(',')}]`, '--dangerously-bypass-hook-trust'];
}
