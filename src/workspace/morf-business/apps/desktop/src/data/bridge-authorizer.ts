/**
 * The write loop's authority in the app. The Volition kernel needs Node, so it runs in main (local-authority.ts) and the
 * renderer asks it over the views bridge. No bridge, or one that cannot authorize, is a denial: fail closed. A bridge
 * that throws is a denial too, in createLocalWriter.
 */
import { currentViewsBridge, type ViewsBridge } from '../experience/business/view-bridge';
import type { WriteAuthorizer } from './local-writer';

export function bridgeAuthorizer(bridge: () => Pick<ViewsBridge, 'authorizeWrite'> | undefined = currentViewsBridge): WriteAuthorizer {
  return async (delta, ctx) => {
    const views = bridge();
    if (!views?.authorizeWrite) return { allowed: false, reason: 'changes need the SkimpCode app' };
    return views.authorizeWrite(delta, ctx.tenantId);
  };
}
