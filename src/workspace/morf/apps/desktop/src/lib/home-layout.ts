// @ts-nocheck
// ISLX: stand-in for Morf's lib/home-layout.ts. Studio Home keeps its own widget set (src/workspace-product/v4/home/home-layout.ts);
// the copied Customize panel reads it from here.
export { WIDGET_CATALOG, WIDGET_KINDS, type HomeWidget, type WidgetKind } from '../../../../../../workspace-product/v4/home/home-layout';
/** ISLX has no agent-workspace cards or developer-only widgets on Home. */
export const isAgentWorkspaceWidget = (_kind: string): boolean => false;
export const isDeveloperWidget = (_kind: string): boolean => false;
