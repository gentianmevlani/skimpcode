// One short-lived stdio relay per native CLI edit. No project code or compiler.
import { createConnection } from 'node:net';

let reply = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: 'SkimpCode could not check this edit. Retry when the workspace is ready.',
  },
};
try {
  const input = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error();
    input.push(chunk);
  }
  const socket = createConnection({ path: process.env.SKIMPCODE_EDIT_SOCKET });
  socket.setTimeout(70_000, () => socket.destroy());
  socket.end(Buffer.concat(input));
  const output = [];
  for await (const chunk of socket) output.push(chunk);
  const decision = JSON.parse(Buffer.concat(output).toString('utf8'));
  if (decision.hookSpecificOutput?.permissionDecision === 'deny') reply = decision;
  else if (JSON.stringify(decision) === '{}') reply = {};
} catch {
  /* Deny if disconnected or unreadable. */
}
process.stdout.write(JSON.stringify(reply) + '\n');
