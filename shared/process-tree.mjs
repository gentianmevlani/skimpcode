/**
 * Starts and stops the programs SkimpCode runs for someone: agent CLIs, commands, hooks and tool servers.
 *
 * Those start programs of their own (a shell, a test runner, a dev server). A signal to the first one alone leaves the
 * others running, and leaves whoever reads its output waiting. So each gets a process group, and a stop goes to the
 * whole group: SIGTERM first, then SIGKILL for what is still there.
 *
 * Something in a group of its own does not hear Ctrl-C or a closed terminal. The program that starts it has to act on
 * SIGINT, SIGTERM and SIGHUP; whatever it still has running when it exits is killed here.
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

// ponytail: on Windows a stop reaches only the program itself; use `taskkill /T` when SkimpCode supports Windows.
const GROUPS = process.platform !== 'win32';
const POLL_MS = 50;

const running = new Set();
const stops = new WeakMap();

/** Signals the whole group. False when nothing is left to signal. */
function signalTree(child, signal) {
  if (!child.pid) return Boolean(child.kill?.(signal)); // It never started; Node's own answer to that is false.
  if (!GROUPS) return child.exitCode === null && child.signalCode === null && child.kill(signal);
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** `spawn`, in a process group of its own. */
export function spawnTree(command, args, options = {}) {
  const child = spawn(command, args, { ...options, detached: GROUPS });
  if (child.pid) {
    running.add(child);
    child.once('exit', () => {
      if (!stops.has(child)) running.delete(child);
    });
  }
  return child;
}

/** Stops a program from `spawnTree` and everything it started. Resolves when they are gone. */
export function stopTree(child, graceMs = 1_500) {
  const already = stops.get(child);
  if (already) return already;
  const stop = (async () => {
    if (signalTree(child, 'SIGTERM')) {
      for (let waited = 0; waited < graceMs && signalTree(child, 0); waited += POLL_MS) await sleep(POLL_MS);
      signalTree(child, 'SIGKILL');
    }
    running.delete(child);
    // Something that left the group can still hold the output open, and `close` waits for that.
    await sleep(POLL_MS);
    child.stdout?.destroy();
    child.stderr?.destroy();
  })();
  stops.set(child, stop);
  return stop;
}

const MAX_OUTPUT = 40_000;

/** How a test runner marks a failure, and how compilers speak of one. Logs do that too, so it only counts without the first. */
const FAILED = [
  /^[ \t]*(?:not ok \d|✖|✗|×|●(?! Console)|FAIL\b|--- FAIL)/gm,
  /^.*(?:\berror(?: TS\d+|\[\w+\])?:|\b\w+Error:|\bpanicked at\b)/gm,
];
/** What is said about a failure ends at the next test, or after this many characters. */
const NEXT_TEST = /^[ \t]*(?:ok \d|✔|✓|# Subtest|PASS\b|--- PASS)/m;
const MAX_FAILURE = 2_000;
const notShown = (n) => `\n… ${n} characters not shown …\n`;

/** What failed first, in a line: the test and the error, as far as the output says so. Otherwise its last line. */
export function firstFailure(text) {
  const lines = FAILED.map((mark) => text.search(mark)).filter((at) => at >= 0).map((at) => {
    const [line, ...next] = text.slice(at, at + MAX_FAILURE).split('\n').map((l) => l.trim()).filter(Boolean);
    // Node's test runner starts a block there and puts the message under it.
    return line.endsWith('|-') ? [line.slice(0, -2).trim(), ...next.slice(0, 2)].join(' ') : line;
  });
  return [...new Set(lines)].join(' ') || text.trimEnd().split('\n').at(-1);
}

/** Shortens long output to its start and end, where the command line and the verdict usually are, and what failed in between. */
export function clipOutput(text, max = MAX_OUTPUT) {
  if (text.length <= max) return text;
  const failed = [];
  let room = max / 2;
  const sign = FAILED.find((mark) => text.search(mark) >= 0);
  for (const { index } of sign ? text.matchAll(sign) : []) {
    if (room < 1) break;
    const about = text.slice(index, index + MAX_FAILURE);
    const next = about.search(NEXT_TEST);
    const from = Math.max(index, failed.at(-1)?.[1] ?? 0);
    const to = Math.min(index + (next < 0 ? about.length : next), from + Math.floor(room));
    if (to <= from) continue;
    failed.push([from, to]);
    room -= to - from + notShown(text.length).length;
  }
  const rest = Math.floor(max / 2 + Math.max(room, 0));
  let at = Math.floor(rest * 0.3);
  const end = text.length - (rest - at);
  let shown = text.slice(0, at);
  for (const [from, to] of [...failed.map(([a, b]) => [a, Math.min(b, end)]), [end, text.length]]) {
    const start = Math.max(from, at);
    if (to <= start) continue;
    if (start > at) shown += notShown(start - at);
    shown += text.slice(start, to);
    at = to;
  }
  return shown;
}

/**
 * Runs a program to its end and collects what it printed. It is stopped, with everything it started, when `signal` says
 * so, after `timeoutMs`, or once it has ended itself and something it left behind keeps the output open. With `stopRest`
 * everything else it left running ends too. `input` is what it reads. `maxOutput` is how many characters are kept.
 */
export function runTree(command, args, { signal, timeoutMs, stopRest, input, maxOutput = MAX_OUTPUT, ...options }) {
  const started = Date.now();
  return new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    const child = spawnTree(command, args, { ...options, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    child.stdin?.on('error', () => {}).end(input); // One that ended without reading it says so in its own way.
    const take = (chunk) => {
      output += chunk;
      // Never hold more than a few times the clip in memory.
      if (output.length > maxOutput * 4) output = clipOutput(output, maxOutput * 2);
    };
    child.stdout.setEncoding('utf8').on('data', take);
    child.stderr.setEncoding('utf8').on('data', take);
    const stop = () => void stopTree(child);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    let leftovers;
    const end = async (code, error) => {
      const durationMs = Date.now() - started;
      clearTimeout(timer);
      clearTimeout(leftovers);
      signal?.removeEventListener('abort', stop);
      if (stopRest) await stopTree(child);
      resolve({
        ok: code === 0 && !timedOut,
        code,
        // eslint-disable-next-line no-control-regex
        output: clipOutput(output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, ''), maxOutput),
        durationMs,
        ...(timedOut ? { timedOut } : {}),
        ...(error ? { error } : {}),
      });
    };
    child.once('error', (err) => end(null, err.message));
    child.once('exit', () => { leftovers = setTimeout(stop, 1_000); });
    child.once('close', (code) => end(code));
  });
}

/** Whether `stopTree` was called on it, so nobody hands it more work. */
export const isStopped = (child) => stops.has(child);

/** Stops everything still running, for a program that is about to end. */
export async function stopAllTrees(graceMs) {
  await Promise.all([...running].map((child) => stopTree(child, graceMs)));
}

process.once('exit', () => {
  for (const child of running) signalTree(child, 'SIGKILL');
});
