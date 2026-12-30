import { parseCallerQuery } from './caller-query.mjs';
import { callerFailure, callerResultCurrent } from './caller-result.mjs';
import { findWorkspaceCallers } from './edit-precheck.mjs';
import { physicalWorkspaceBinding } from './flow-authority.mjs';

function location({ path, line, column }) {
  return `\`${path}:${line}:${column}\``;
}

function describe({ report, baselineErrors }) {
  const { symbol, declaration, calls, total, files, truncated, mode } = report;
  const lines = [
    `Found ${total} direct TypeScript call${total === 1 ? '' : 's'} to \`${symbol}\` in ${files} file${files === 1 ? '' : 's'}.`,
    `Declared at ${location(declaration)}.`,
  ];
  if (mode === 'definition') lines.splice(0, 2, `\`${symbol}\` is defined at ${location(declaration)}.`);
  if (mode === 'references') lines[0] = `Found ${total} TypeScript reference${total === 1 ? '' : 's'} to \`${symbol}\` in ${files} file${files === 1 ? '' : 's'}.`;
  if (mode === 'affected-tests') lines[0] = `Found ${files} test file${files === 1 ? '' : 's'} referencing \`${symbol}\` directly.`;
  if (truncated) lines.push(`Showing the first ${calls.length} of ${total} locations.`);
  if (calls.length) lines.push(calls.map(c => `- ${location(c)}${c.caller ? ' in \`' + c.caller + '\`' : ''}`).join('\n'));
  if (mode === 'affected-tests') lines.push('These are test suggestions. Indirect coverage and nonstandard test names can be missed.');
  else if (mode === 'references') lines.push('Only resolved uses in the checked project are shown. Imports, re-exports and dynamic access are excluded.');
  else if (!mode) lines.push('Only direct calls resolved in this checked TypeScript project are shown. Dynamic calls and callbacks can be missed.');
  if (baselineErrors) lines.push(`TypeScript reported ${baselineErrors} existing error${baselineErrors === 1 ? '' : 's'}. Results may be incomplete.`);
  return lines.join('\n\n');
}

// A persisted "verified" flag alone cannot authorize source links after a restart.
export function signedInspection(host, conversationId, turn) {
  try {
    const { receipt, verification } = turn;
    if (verification?.status !== 'CALLERS' || !host._checkLocalReceipt(receipt).valid) return false;
    const { core } = receipt;
    return core.localCheck === 'ts-callers' && core.modelInvoked === false && core.tokensUsed === 0 &&
      core.conversationId === conversationId && core.turnId === turn.turnId && core.requestId === turn.requestId &&
      core.callerReportSha256 === host._sha256(verification.callers) &&
      core.projectSnapshotSha256 === verification.snapshotHash && core.baselineErrors === verification.baselineErrors &&
      core.intentHash === host._sha256(turn.prompt) && core.outputHash === host._sha256(turn.assistantText);
  } catch {
    return false;
  }
}

// The session owns cancellation. Keep the report private to this request until
// permissions, workspace identity and the entire project view are checked again.
export function callerInspection(host, { prompt, workspaceRoot, requestId, conversationId, actor }) {
  const query = parseCallerQuery(prompt);
  const allowed = (operation, targetResource) => host.flowAuthority.evaluateBoundary({
    operation, targetResource, requestId, conversationId, actor, requiredScope: 'read_only',
    ...(operation === 'capability.execute' ? { capabilityId: 'ts-callers' } : {}),
    consumeGrant: false, requestApproval: false,
  }).allowed;
  const physicalRoot = physicalWorkspaceBinding(workspaceRoot);
  const currentRoot = () => physicalRoot && host.workspaceRoot === workspaceRoot &&
    physicalWorkspaceBinding(workspaceRoot) === physicalRoot;
  const authorized = () => allowed('capability.execute', 'ts-callers') &&
    allowed('filesystem.search', '.') && (!query.path || allowed('filesystem.read', query.path));
  let result;
  return {
    async run({ signal }) {
      if (!query?.valid) result = callerFailure('INVALID_CALLER_QUERY');
      else if (!currentRoot()) result = callerFailure('STALE');
      else if (!authorized()) result = callerFailure('AUTHORITY_DENIED');
      else result = await findWorkspaceCallers({ workspaceRoot, signal, symbol: query.symbol, path: query.path, mode: query.mode });
      return { providerId: 'local-intelligent', modelInvoked: false, tokensUsed: 0 };
    },
    finish() {
      if (!result?.ok) return result ?? callerFailure('LANGUAGE_UNAVAILABLE');
      if (!currentRoot()) return callerFailure('STALE');
      const { report, baselineErrors, revision, warm, snapshotHash } = result;
      const paths = new Set([report.declaration.path, ...report.calls.map(c => c.path)]);
      if (!authorized() || [...paths].some(path => !allowed('filesystem.read', path)))
        return callerFailure('AUTHORITY_DENIED');
      if (!currentRoot() || !callerResultCurrent(result, workspaceRoot)) return callerFailure('STALE');
      return { ok: true, text: describe(result), verification: {
        ran: true, status: 'CALLERS', callers: report, baselineErrors, revision, warm, snapshotHash,
      } };
    },
  };
}
