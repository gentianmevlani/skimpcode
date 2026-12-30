/**
 * Watches an agent CLI that has gone quiet while it runs a command.
 *
 * - Says once per command that it is still running, so a slow build does not look like a frozen app.
 * - Stops a bare `cat` that waits for input nobody will send. Models write `cat > file` without a heredoc; Claude Code
 *   gives commands an open stdin, moves them to the background after 2 minutes and then waits for them, so one such
 *   command could freeze a turn for many minutes. Only that `cat` is stopped, and the agent carries on.
 */
import { execFile } from 'node:child_process';

const TICK_MS = 5_000;
const NOTICE_MS = 30_000;
const STARVED_SECONDS = 10;

/** Seconds from ps `etime`, which looks like `[[dd-]hh:]mm:ss`. */
function etimeSeconds(etime) {
  const [clock, days = 0] = etime.split('-').reverse();
  return Number(days) * 86_400 + clock.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * Pids below `rootPid` that are a bare `cat` starved of input, from `ps -axo pid=,ppid=,etime=,args=` output.
 * In a pipeline such as `npm test | cat` the shell has other children, so only a `cat` that is alone counts.
 * ponytail: `cat` is the only command seen doing this; add others here when they turn up.
 */
export function findStarvedReaders(psOutput, rootPid, minSeconds = STARVED_SECONDS) {
  const rows = String(psOutput)
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+([\d:-]+)\s+(.*?)\s*$/.exec(line))
    .filter(Boolean)
    .map(([, pid, ppid, etime, args]) => ({ pid: Number(pid), ppid: Number(ppid), seconds: etimeSeconds(etime), args }));
  const children = new Map();
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) || []), row]);

  const starved = [];
  const queue = [...(children.get(rootPid) || [])];
  const seen = new Set();
  while (queue.length) {
    const row = queue.pop();
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    queue.push(...(children.get(row.pid) || []));
    const alone = row.ppid !== rootPid && children.get(row.ppid).length === 1 && !children.has(row.pid);
    if (alone && row.seconds >= minSeconds && /^(?:\/(?:usr\/)?bin\/)?cat$/.test(row.args)) starved.push(row.pid);
  }
  return starved;
}

/** Starts watching `pid`. Report every output chunk with `heard()` and every tool step with `tool(step)`, then `stop()`. */
export function startWatchdog({ pid, onNotice, tickMs = TICK_MS, noticeMs = NOTICE_MS, starvedSeconds = STARVED_SECONDS }) {
  const open = new Map(); // running tool steps by id
  let lastHeard = Date.now();
  let checking = false;

  const timer = setInterval(() => {
    const now = Date.now();
    if (!open.size || now - lastHeard < Math.min(noticeMs, starvedSeconds * 1000)) return;
    for (const step of open.values()) {
      if (step.noticed || now - step.since < noticeMs) continue;
      step.noticed = true;
      onNotice?.(`Still running after ${Math.round((now - step.since) / 1000)}s: ${[step.name, step.target].filter(Boolean).join(' ')}. Press Ctrl+C to stop the turn.`);
    }
    if (checking || process.platform === 'win32') return;
    checking = true;
    execFile('ps', ['-axo', 'pid=,ppid=,etime=,args='], { maxBuffer: 16 * 1024 * 1024, timeout: 4_000 }, (err, stdout) => {
      checking = false;
      if (err || !open.size) return;
      for (const starved of findStarvedReaders(stdout, pid, starvedSeconds)) {
        try {
          process.kill(starved, 'SIGTERM');
          onNotice?.('Stopped a `cat` that was waiting for input. The agent carries on.');
        } catch {
          /* it finished by itself */
        }
      }
    });
  }, tickMs);
  timer.unref?.();

  return {
    heard() {
      lastHeard = Date.now();
    },
    tool({ id, name, target, done }) {
      if (done) open.delete(id);
      else open.set(id, { since: Date.now(), ...open.get(id), ...(name ? { name } : {}), ...(target ? { target } : {}) });
    },
    stop() {
      clearInterval(timer);
      open.clear();
    },
  };
}
