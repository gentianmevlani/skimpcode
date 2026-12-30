// Run drafts in separate scratch directories. Callers explicitly supply authorized
// text-only providers. Never give a provider a workspace handle or grading evidence.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { repairExpression } from './checked-expression.mjs';
import { independentDraft } from './independent-draft.mjs';
import { closeWorkspace } from './edit-precheck.mjs';

export function agree(first, second) {
  return first.completed === true && second.completed === true &&
    typeof first.source === 'string' && first.source.length > 0 && first.source === second.source;
}

export async function pairedRepair({ path, source, prompt, primary, fallback, signal, authorize }) {
  if (!/^[\w-]+\.ts$/.test(path) || !source || !prompt) throw Error('Expected one TypeScript file and request');
  const runs = [];
  async function draft(provider, independent) {
    const allowed = () => !signal.aborted && authorize(provider.id, path) === true;
    if (!allowed()) throw Error('Unauthorized repair provider');
    const root = mkdtempSync(join(tmpdir(), 'skimp-draft-'));
    try {
      writeFileSync(join(root, path), source);
      const generate = independent ? independentDraft(provider.generate) : provider.generate;
      const result = await repairExpression({ workspaceRoot: root, path, prompt, signal, authorize: allowed, generate });
      runs.push({ provider: provider.id, independent, attempts: result.attempts });
      if (!allowed()) throw Error('Authorization expired');
      return { completed: result.completed, source: readFileSync(join(root, path), 'utf8') };
    } finally {
      try { await closeWorkspace(root); }
      finally { rmSync(root, { recursive: true, force: true }); }
    }
  }
  const first = await draft(primary, false);
  if (first.completed && agree(first, await draft(primary, true)))
    return { proposal: first.source, route: 'agreement', runs };
  if (!fallback) return { proposal: null, route: 'abstain', runs };
  const last = await draft(fallback, false);
  return { proposal: last.completed ? last.source : null, route: 'fallback', runs };
}
