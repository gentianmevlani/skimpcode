import type { WorkspaceStarter, WorkspaceStarterResult } from '../../../shared/workspace-starters';
import { runBridge } from './desktop';
import type { V4Ctx } from './model';
import { requestAppPreview } from './tools';

/** The open thread keeps the agent it has. */
export const giveToSkim = async (_ctx: V4Ctx): Promise<void> => undefined;

function joinDraft(first: string, draft: string): string {
  if (!first) return draft;
  if (!draft) return first;
  return /\s$/.test(first) || /^\s/.test(draft) ? `${first}${draft}` : `${first} ${draft}`;
}

/** Copies a template into a project of its own, opens it, and leaves the first request in the prompt box. A page runs in the browser beside it right away. Pages and complete apps go to SkimpCode Projects; other templates ask where, and it is false when they changed their mind. */
export async function startFrom(ctx: V4Ctx, starter: WorkspaceStarter, /** Said ahead of the template's own request. */ first = '', /** The page of it to show first. */ page = ''): Promise<boolean> {
  const create = window.islx?.createStarter;
  if (!create) throw new Error('Creating a project from a template needs the SkimpCode desktop app.');
  const result = (await create(starter.slug, undefined, starter.kind)) as WorkspaceStarterResult | null | undefined;
  if (!result || !(await ctx.openProject(result.root))) return false;
  if (starter.kind !== 'blank') await giveToSkim(ctx);
  ctx.modal(null);
  const prompt = joinDraft(first, result.draft);
  ctx.draft(prompt);
  // A window with no runner still gets the project and its request.
  const running = (starter.kind === 'landing' || starter.kind === 'shop') && await runBridge()?.start(result.root).then(() => true, () => false);
  if (running) requestAppPreview(ctx.client.getSnapshot().activeConversationId, page);
  const folder = result.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || starter.name;
  ctx.toast(prompt.trim()
    ? `Created ${folder} — press Enter in the prompt box to start.`
    : `Created ${folder} — describe what you want to build in the prompt box.`);
  return true;
}
