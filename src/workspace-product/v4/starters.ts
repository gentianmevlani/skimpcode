import type { WorkspaceStarter, WorkspaceStarterResult } from '../../../shared/workspace-starters';
import { runBridge } from './desktop';
import type { V4Ctx } from './model';
import { requestAppPreview } from './tools';

/** The open thread keeps the agent it has. */
export const giveToSkim = async (_ctx: V4Ctx): Promise<void> => undefined;

/** Copies a template into a project of its own, opens it, and leaves the first request in the prompt box. A page runs in the browser beside it right away. Pages and complete apps go to SkimpCode Projects; other templates ask where, and it is false when they changed their mind. */
export async function startFrom(ctx: V4Ctx, starter: WorkspaceStarter, /** Said ahead of the template's own request. */ first = '', /** The page of it to show first. */ page = ''): Promise<boolean> {
  const result = (await window.islx?.createStarter?.(starter.slug, undefined, starter.kind)) as WorkspaceStarterResult | null | undefined;
  if (!result || !(await ctx.openProject(result.root))) return false;
  if (starter.kind !== 'blank') await giveToSkim(ctx);
  ctx.modal(null);
  ctx.draft(first + result.draft);
  // A window with no runner still gets the project and its request.
  const running = (starter.kind === 'landing' || starter.kind === 'shop') && await runBridge()?.start(result.root).then(() => true, () => false);
  if (running) requestAppPreview(ctx.client.getSnapshot().activeConversationId, page);
  ctx.toast(`Created ${result.root.split('/').pop() || starter.name} — press Enter in the prompt box to start.`);
  return true;
}
