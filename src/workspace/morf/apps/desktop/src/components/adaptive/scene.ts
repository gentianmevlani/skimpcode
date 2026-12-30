// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * Jargonaut Stage scenes: how one validated workspace is composed on screen. Pure, no React.
 *
 * The workspace spec (rows of spans) stays the single source of layout truth, so resize/move/save keep
 * working exactly as before. A scene only decides presentation: which hero leads, which sections the hero
 * absorbs, and that the detail panel becomes an inspector rail beside the work instead of a grid cell.
 */
import type { AdaptiveWorkspace, LayoutItem, WorkspaceComponent } from '../../../shared/adaptive-workspace';
import { GRID_COLUMNS } from '../../../shared/adaptive-workspace';
import { SCENE_LABEL, type SceneKind } from '../../../shared/adaptive-context';

// The scene vocabulary lives in shared/ so main can validate the scene a context names.
export { SCENE_LABEL, type SceneKind };

/** The present intent, read from what the workspace holds (never from the words that made it). */
export function sceneOf(ws: AdaptiveWorkspace): SceneKind {
  const types = new Set(ws.components.map((c) => c.type));
  if (types.has('kanban') && ws.components.some((c) => c.dataSource === 'deal')) return 'pipeline';
  if (types.has('calendar')) return 'morning';
  const surfaces = ws.components.filter((c) => c.type !== 'detail-panel' && c.type !== 'metric-card');
  if (surfaces.length >= 2 && ws.layout.rows.some((r) => r.length >= 2 && r.every((i) => surfaces.some((s) => s.id === i.componentId)))) return 'compare';
  return 'overview';
}

export interface PlacedSection { readonly component: WorkspaceComponent; readonly row: number; readonly col: number; readonly span: number; readonly specSpan: number }
export interface StageLayout {
  readonly scene: SceneKind;
  readonly sections: readonly PlacedSection[];
  /** The detail panel, shown as the inspector rail; null when the workspace has none. */
  readonly inspector: WorkspaceComponent | null;
  /** Sections the hero shows itself (pipeline: the value and count metrics). */
  readonly absorbed: readonly string[];
}

/**
 * Grid placement for the stage. Rows keep their order and relative spans; a row that lost members to the
 * hero or the inspector is rescaled to fill the twelve columns, so nothing leaves a hole.
 */
export function stageLayout(ws: AdaptiveWorkspace): StageLayout {
  const scene = sceneOf(ws);
  const byId = new Map(ws.components.map((c) => [c.id, c] as const));
  const inspector = ws.components.find((c) => c.type === 'detail-panel') ?? null;
  const absorbed = scene === 'pipeline' ? ws.components.filter((c) => c.type === 'metric-card' && c.dataSource === 'deal').map((c) => c.id) : [];
  const keep = (i: LayoutItem) => byId.has(i.componentId) && i.componentId !== inspector?.id && !absorbed.includes(i.componentId);
  const sections: PlacedSection[] = [];
  let rowNo = 1;
  for (const row of ws.layout.rows) {
    const items = row.filter(keep);
    if (items.length === 0) continue;
    const total = items.reduce((a, i) => a + i.span, 0);
    const spans = fill(items.map((i) => i.span), total);
    let col = 1;
    items.forEach((item, k) => {
      sections.push({ component: byId.get(item.componentId)!, row: rowNo, col, span: spans[k]!, specSpan: item.span });
      col += spans[k]!;
    });
    rowNo++;
  }
  return { scene, sections, inspector, absorbed };
}

/** Scale spans to sum to 12, largest remainder first, never below 1. */
function fill(spans: readonly number[], total: number): number[] {
  if (total === GRID_COLUMNS) return [...spans];
  const raw = spans.map((s) => (s / total) * GRID_COLUMNS);
  const out = raw.map((r) => Math.max(1, Math.floor(r)));
  let left = GRID_COLUMNS - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) out[order[k]![1]]! += 1;
  return out;
}

/** What Jargonaut offers next, given where the user is. Every entry is a command the session accepts in that scene. */
/** The five records the fixed suggestions are about; an app with none of them is offered its own records instead. */
export const ROLE_KEYS = ['appointment', 'quote', 'customer', 'deal', 'task'] as const;

/** `own` is the labels of the app's records beyond the roles; `roleless` is an app that has none of the five. */
export function suggestionsFor(scene: SceneKind | null, selectedTitle: string | null, own: readonly string[] = [], roleless = false): readonly string[] {
  const base = selectedTitle ? ['Make this bigger'] : [];
  const mine = own.slice(0, 3).map((l) => `Show ${l.toLowerCase()}`);
  if (roleless && mine.length) return [...base, ...mine, 'What needs my attention?'];
  switch (scene) {
    case 'morning': return [...base, 'Show my sales pipeline', 'Show appointments next to open quotes', 'Save this as Morning'];
    case 'pipeline': return [...base, 'Show appointments next to open quotes', "Show today's schedule", 'Save this as Pipeline'];
    case 'compare': return [...base, 'Make the appointments section bigger', 'Show quotes over $5,000', 'Clear filters'];
    case 'overview': return [...base, "Show today's schedule", 'Show my sales pipeline', 'Show appointments next to open quotes'];
    default: return ["Show today's schedule", 'Show my sales pipeline', 'Show appointments next to open quotes', 'What needs my attention?'];
  }
}
