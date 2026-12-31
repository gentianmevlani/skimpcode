// A CLI hook can veto a tool, never grant permission or write files. Keep the
// compiler in the same host as the editor so both see the same versions.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { rejectionTracker } from './edit-rejections.mjs';
import { createServer } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { digest } from './edit-versions.mjs';
import { editHookTurn } from './edit-hook-turn.mjs';
import { needsWarmup, precheckNativeEdits, warmWorkspace, parseWorkspacePatch, readEditText } from './edit-precheck.mjs';

function deny(reason) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason.slice(0, 2000),
    },
  };
}

function proposed(root, { tool_name: tool, tool_input: input }) {
  if (tool === 'apply_patch') {
    // Codex may name a file by its full path. Content lines start with +, - or a space, so only headers match.
    const patch = String(input.command).replace(/^(\*\*\* (?:(?:Add|Delete|Update) File|Move to): )(\/.+)$/gm, (line, head, path) =>
      path.startsWith(root + '/') ? head + relative(root, path) : line);
    return parseWorkspacePatch(patch, (path) => readEditText(root, path));
  }
  if (!['Edit', 'MultiEdit', 'Write'].includes(tool) || typeof input.file_path !== 'string') throw new Error();
  const path = relative(root, resolve(root, input.file_path));
  const before = readEditText(root, path);
  let after = before;
  if (tool === 'Write') {
    if (typeof input.content !== 'string') throw new Error();
    after = input.content;
  } else {
    const replacements = tool === 'MultiEdit' ? input.edits : [input];
    if (!Array.isArray(replacements) || !replacements.length) throw new Error();
    for (const { old_string: old, new_string: text, replace_all: all = false } of replacements) {
      if (typeof old !== 'string' || typeof text !== 'string' || typeof all !== 'boolean') throw new Error();
      if (old === '' && !after) {
        after = text;
        continue;
      }
      if (!old || !after || !after.includes(old) || (!all && after.indexOf(old) !== after.lastIndexOf(old)))
        throw new Error();
      after = after.replaceAll(old, () => text);
    }
  }
  return [{ path, before, after }];
}

/** Full paths a refused call names. */
function targets(root, { tool_name: tool, tool_input: input }) {
  const paths = tool === 'apply_patch'
    ? [...String(input.command).matchAll(/^\*\*\* (?:(?:Add|Delete|Update) File|Move to): (.+)$/gm)].map((m) => m[1])
    : [input.file_path];
  return paths.map((path) => resolve(root, path));
}

// A large project needs well over ten seconds before its first check. The relay, the socket and the CLI's own
// hook timeout (workspace-host-ipc.ts) each allow a little longer than this, in that order.
const WARMUP_MS = 60_000;

const unavailable = {
  code: 'EDIT_CHECK_UNAVAILABLE',
  reason: 'Cannot verify this edit. Re-read the target and use an exact, workspace-relative change.',
};

export async function checkTool(root, input, turn) {
  try {
    if (input.hook_event_name !== 'PreToolUse' || (input.cwd && realpathSync(input.cwd) !== root)) throw new Error();
    // Match the operation, not the per-call ID. Never grant a native write on replay.
    const request = digest(JSON.stringify([input.tool_name, input.tool_input]));
    const replay = turn?.replay(request);
    if (replay) return deny([replay.code, replay.reason].join('\n'));
    let edits = proposed(root, input);
    // Wait here rather than refuse: an agent told to retry burns its turn's six retries before the checker is up.
    if (needsWarmup(root, edits.map((e) => e.path))) {
      await Promise.race([warmWorkspace(root), wait(WARMUP_MS, undefined, { ref: false })]);
      edits = proposed(root, input); // the file may have changed meanwhile
    }
    const blocked = turn?.begin(edits, input.tool_name);
    if (blocked) return deny([blocked.code, blocked.reason].join('\n'));
    // Keep the 100 ms diagnostic deadline. A delayed worker can finish the
    // same proposal locally, without asking the model to repeat a tool call.
    // Each poll validates the original before text again and cannot write.
    const deadline = performance.now() + 2000;
    const check = () => precheckNativeEdits({ workspaceRoot: root, edits }, turn?.publication);
    let result = await check();
    for (let i = 0; result.code === 'DIAGNOSTICS_PENDING' && i < 16 && performance.now() + 150 < deadline; i++) {
      await wait(50);
      if (!turn?.poll()) break;
      result = await check();
    }
    const stop = turn?.record(edits, result, request);
    if (stop) return deny([stop.code, stop.reason].join('\n'));
    if (result.ok) return {}; // Continue the CLI's ordinary checks.
    const errors = result.diagnostics.map(
      (d) => d.path + '(' + d.line + ',' + d.column + '): TS' + d.code + ' ' + d.message,
    );
    return deny([result.code, result.reason, ...errors].join('\n'));
  } catch (error) {
    if (error.code === 'UNSAFE_PATH') {
      turn?.decline(targets(root, input));
      return deny('This file is outside the open folder or protected, so it was not changed. Do not retry it. ' +
        'Finish the rest of the job, then tell the user which file was left and that opening its folder allows the edit.');
    }
    const reason =
      error.code === 'STALE'
        ? { code: 'STALE', reason: 'Read the current file and retry this edit.' }
        : unavailable;
    turn?.stop(reason);
    return deny(reason.reason);
  }
}

const sockets = new Map();
process.once('exit', () => {
  for (const entry of sockets.values()) entry.cleanup();
});
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const command =
  'ELECTRON_RUN_AS_NODE=1 ' +
  quote(process.execPath) +
  ' ' +
  quote(fileURLToPath(new URL('./edit-hook-client.mjs', import.meta.url)));

function start(root, key) {
  // Short path for macOS sockaddr_un. mkdtemp creates a private directory (0700).
  const dir = mkdtempSync('/tmp/skimp-hook-');
  const path = join(dir, 'check');
  const entry = { path, active: null };
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    // Pin the lease on connection. A delayed relay from one request must
    // never consume the next turn's repair budget.
    const turn = entry.active;
    if (!turn) return socket.destroy();
    turn.open();
    let complete = false;
    const failed = () => {
      if (!complete) turn.stop(unavailable);
      socket.destroy();
    };
    socket.setTimeout(75_000, failed);
    socket.on('error', failed);
    socket.once('close', () => {
      if (!complete) {
        turn.stop(unavailable);
        turn.close();
      }
    });
    let bytes = 0;
    const data = [];
    socket.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) return failed();
      data.push(chunk);
    });
    socket.once('end', async () => {
      const refused = deny('Edit check unavailable.');
      let result = refused;
      try {
        if (entry.active === turn)
          result = await checkTool(root, JSON.parse(Buffer.concat(data).toString('utf8')), turn);
      } catch {
        turn.stop(unavailable);
      }
      if (socket.destroyed) return;
      complete = true;
      turn.close();
      socket.end(JSON.stringify(entry.active === turn ? result : refused));
    });
  });
  server.maxConnections = 8;
  entry.cleanup = () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Already closed or removed. */
    }
  };
  entry.close = () => {
    if (sockets.get(key) !== entry) return;
    sockets.delete(key);
    clearTimeout(entry.timer);
    server.close();
    entry.cleanup();
  };
  entry.ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.unref();
      resolve();
    });
  });
  sockets.set(key, entry);
  return entry;
}

// A provider can return JSON that looks exactly like a hook report. Only a
// relay acquired during this invocation can contribute a history observation.
// The tracker binds object identity, checkout and contents, including the
// final readback. It is independent of authorization for a stronger retry.
const observing = new AsyncLocalStorage();
export function observeNativeEdits() {
  const reports = rejectionTracker();
  return {
    run: (fn) => observing.run(reports, fn),
    consume: reports.consume,
  };
}

// Retain the socket name while Claude is warm. No request runs between turns.
export async function acquireEditHook(workspaceRoot, idleMs = 600_000, onLimit) {
  const history = observing.getStore();
  const root = realpathSync(workspaceRoot);
  const key = sockets.get(root)?.active ? Symbol() : root;
  const entry = sockets.get(key) ?? start(root, key);
  const turn = editHookTurn(root, onLimit);
  entry.active = turn;
  clearTimeout(entry.timer);
  try {
    await entry.ready;
  } catch (error) {
    entry.close();
    throw error;
  }
  void warmWorkspace(root);
  let released = false;
  let reported = false;
  return {
    command,
    finish() {
      const report = turn.finish();
      if (!released && !reported && report.checks) history?.remember(root, report);
      reported = true;
      return report;
    },
    declined: turn.declined,
    env: { SKIMPCODE_EDIT_SOCKET: entry.path },
    /** The same check without the relay, for a caller that asks something else first. Returns why not, or null. */
    async check(input) {
      if (entry.active !== turn) return 'Edit check unavailable.';
      turn.open();
      try {
        const { hookSpecificOutput: out } = await checkTool(root, input, turn);
        return out?.permissionDecision === 'deny' ? out.permissionDecisionReason : null;
      } finally {
        turn.close();
      }
    },
    release() {
      if (released) return;
      released = true;
      turn.stop(unavailable);
      turn.publication.release();
      entry.active = null;
      if (!idleMs || key !== root) entry.close();
      else entry.timer = setTimeout(entry.close, idleMs).unref();
    },
  };
}
