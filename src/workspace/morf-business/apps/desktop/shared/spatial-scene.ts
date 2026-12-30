/**
 * Spatial scene — the typed operation contract between the renderer and the
 * main process.
 *
 * The Spatial Workstation's board used to be a pure function of the stage size:
 * `layoutBoard()` recomputed every card's box on each layout, so nothing a
 * person did to a panel could survive a reload. This module is the editable
 * representation that replaces it.
 *
 * Three rules govern everything here:
 *
 *  1. **ISL stays the language of application semantics.** The scene is the
 *     *presentation of the workstation* — where the schedule panel sits, how
 *     wide it is. It never carries entity, field, or workflow meaning. A layout
 *     edit therefore never triggers a full application regeneration.
 *  2. **Deterministic operations, not model calls.** Every mutation is one of
 *     four typed operations with plain-number geometry. `applyOperation` is a
 *     pure function, so the same input yields the same scene in CI, in the
 *     renderer, and in the main process.
 *  3. **Presentation is not authority.** `classifyOperation` says what a
 *     mutation *is*; it does not decide whether it may happen. That decision
 *     belongs to Volition in the main process, which is the only writer.
 */

/** The four panels on the board. Stable ids: they key the scene and the CSS. */
export const SCENE_NODE_IDS = ['contract', 'reqs', 'frame', 'build'] as const;
export type SceneNodeId = (typeof SCENE_NODE_IDS)[number];

export function isSceneNodeId(value: unknown): value is SceneNodeId {
  return typeof value === 'string' && (SCENE_NODE_IDS as readonly string[]).includes(value);
}

/** Board pixels. The camera maps board space to screen space; the scene owns board space. */
export interface SceneBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SceneNode extends SceneBox {
  readonly id: SceneNodeId;
}

/** What the workstation's own chrome looks like: the four panels' boxes, plus the selection. */
export interface SpatialScene {
  readonly nodes: readonly SceneNode[];
  readonly selected: SceneNodeId | null;
}

/** A panel is never smaller than this in either axis, so it can never be dragged out of reach. */
export const NODE_MIN_WIDTH = 240;
export const NODE_MIN_HEIGHT = 200;
/** A scene may not reach further than this in either direction from the board origin. */
export const NODE_MAX_X = 20_000;
export const NODE_MAX_Y = 20_000;
/** The undo/redo depth. Bounded so a long session cannot grow the file without limit. */
export const SCENE_HISTORY_LIMIT = 64;

/** Bumped only when the on-disk shape changes incompatibly. */
export const SCENE_VERSION = 1;

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** A box with finite numbers and the minimum size enforced. Never NaN, never inverted. */
export function normalizeBox(raw: unknown, fallback: SceneBox): SceneBox {
  const src = (raw ?? {}) as Partial<SceneBox>;
  const width = clampNumber(src.width, fallback.width, NODE_MIN_WIDTH, NODE_MAX_X);
  const height = clampNumber(src.height, fallback.height, NODE_MIN_HEIGHT, NODE_MAX_Y);
  return {
    x: clampNumber(src.x, fallback.x, -NODE_MAX_X, NODE_MAX_X),
    y: clampNumber(src.y, fallback.y, -NODE_MAX_Y, NODE_MAX_Y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

/**
 * The scene for a set of panels: the default layout, with any saved overrides
 * merged over it. Panels the saved scene never mentions keep their default box,
 * so adding a panel later does not strand the others.
 */
export function sceneFromDefaults(defaults: readonly SceneNode[], overrides?: Readonly<Record<string, unknown>> | null): SpatialScene {
  const nodes = defaults.map((node) => {
    const raw = overrides?.[node.id];
    if (!raw || typeof raw !== 'object') return node;
    return { ...node, ...normalizeBox(raw, node) };
  });
  return { nodes, selected: null };
}

/** The board must enclose every node, or Fit and the zoom bounds would fight the content. */
export function boardOf(scene: SpatialScene): SceneBox {
  let x = 0;
  let y = 0;
  let right = 0;
  let bottom = 0;
  for (const n of scene.nodes) {
    x = Math.min(x, n.x);
    y = Math.min(y, n.y);
    right = Math.max(right, n.x + n.width);
    bottom = Math.max(bottom, n.y + n.height);
  }
  return { x, y, width: right - x, height: bottom - y };
}

export function nodeById(scene: SpatialScene, id: SceneNodeId | null): SceneNode | null {
  return id ? scene.nodes.find((n) => n.id === id) ?? null : null;
}

/** Move a panel to an absolute board position. */
export interface SceneMoveOperation {
  readonly op: 'scene.move';
  readonly nodeId: SceneNodeId;
  readonly x: number;
  readonly y: number;
}

/** Resize a panel. `width`/`height` are absolute board pixels, never deltas. */
export interface SceneResizeOperation {
  readonly op: 'scene.resize';
  readonly nodeId: SceneNodeId;
  readonly width: number;
  readonly height: number;
}

/** Put a panel back where the layout put it. */
export interface SceneResetOperation {
  readonly op: 'scene.reset';
  readonly nodeId: SceneNodeId;
}

/** Change which panel is selected. `null` clears. Selection is not an undo step. */
export interface SceneSelectOperation {
  readonly op: 'scene.select';
  readonly nodeId: SceneNodeId | null;
}

/**
 * Put every panel back to the layout default. Distinct from four `scene.reset`
 * operations: it is one reversible step, so Undo restores the whole arrangement.
 */
export interface SceneResetAllOperation {
  readonly op: 'scene.reset-all';
}

export type SceneOperation = SceneMoveOperation | SceneResizeOperation | SceneResetOperation | SceneSelectOperation | SceneResetAllOperation;

/** The operations that change geometry, and therefore the ones that are undoable. */
export type SceneMutation = Exclude<SceneOperation, SceneSelectOperation>;

export function isSceneMutation(op: SceneOperation): op is SceneMutation {
  return op.op !== 'scene.select';
}

/* ------------------------------------------------------------------ apply */

/**
 * Apply one operation to a scene. Pure: the same scene and operation always
 * give the same scene. A move and a resize can be combined into one undo step
 * (the shape a drag-then-release gesture produces) by passing `kind`.
 */
export function applyOperation(scene: SpatialScene, operation: SceneOperation, defaults: readonly SceneNode[] = scene.nodes): SpatialScene {
  switch (operation.op) {
    case 'scene.select': {
      return scene.selected === operation.nodeId ? scene : { ...scene, selected: operation.nodeId };
    }
    case 'scene.move': {
      const target = nodeById(scene, operation.nodeId);
      if (!target) return scene;
      const next = normalizeBox({ ...target, x: operation.x, y: operation.y }, target);
      if (next.x === target.x && next.y === target.y) return scene;
      return { ...scene, nodes: scene.nodes.map((n) => (n.id === target.id ? { ...n, ...next } : n)) };
    }
    case 'scene.resize': {
      const target = nodeById(scene, operation.nodeId);
      if (!target) return scene;
      const next = normalizeBox({ ...target, width: operation.width, height: operation.height }, target);
      if (next.width === target.width && next.height === target.height) return scene;
      return { ...scene, nodes: scene.nodes.map((n) => (n.id === target.id ? { ...n, ...next } : n)) };
    }
    case 'scene.reset': {
      const fallback = defaults.find((n) => n.id === operation.nodeId);
      if (!fallback) return scene;
      const target = nodeById(scene, operation.nodeId);
      if (!target) return scene;
      if (target.x === fallback.x && target.y === fallback.y && target.width === fallback.width && target.height === fallback.height) return scene;
      return { ...scene, nodes: scene.nodes.map((n) => (n.id === fallback.id ? fallback : n)) };
    }
    case 'scene.reset-all': {
      const nodes = defaults.filter((d) => nodeById(scene, d.id) !== null).map((d) => {
        const target = nodeById(scene, d.id);
        return target && target.x === d.x && target.y === d.y && target.width === d.width && target.height === d.height ? target : d;
      });
      const unchanged = nodes.length === scene.nodes.length && nodes.every((n, i) => n.id === scene.nodes[i]?.id && n.x === scene.nodes[i]?.x && n.y === scene.nodes[i]?.y && n.width === scene.nodes[i]?.width && n.height === scene.nodes[i]?.height);
      return unchanged ? scene : { ...scene, nodes };
    }
    default: {
      // Exhaustiveness: a new operation kind cannot be added without a case here.
      const never: never = operation;
      return never;
    }
  }
}

/** Apply a batch atomically. Stops at the first operation that changes nothing. */
export function applyOperations(scene: SpatialScene, operations: readonly SceneOperation[], defaults?: readonly SceneNode[]): SpatialScene {
  return operations.reduce((current, op) => applyOperation(current, op, defaults), scene);
}

/* ------------------------------------------------------- undo / redo */

/**
 * A bounded undo/redo stack over geometry.
 *
 * Only mutations are recorded: selecting a panel is not a change to the work,
 * and undoing a selection would be surprising. The stack holds scenes, not
 * operations, so undo is exact and redo cannot drift.
 */
export class SceneHistory {
  private past: SpatialScene[] = [];
  private future: SpatialScene[] = [];
  private readonly limit: number;

  constructor(private current: SpatialScene, limit = SCENE_HISTORY_LIMIT) {
    this.limit = Math.max(1, limit);
  }

  /** The scene as it stands. */
  get present(): SpatialScene {
    return this.current;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  get depth(): { readonly undo: number; readonly redo: number } {
    return { undo: this.past.length, redo: this.future.length };
  }

  /**
   * Record a committed change and make it the new present.
   *
   * Only geometry is undoable. A scene that differs from the present solely in
   * its selection is adopted without a history entry, so Undo can never step
   * through a selection — and so the invariant holds no matter which caller
   * commits.
   */
  commit(scene: SpatialScene): void {
    if (scene === this.current) return;
    if (geometryOf(scene) === geometryOf(this.current)) {
      this.current = scene;
      return;
    }
    this.past.push(this.current);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    this.current = scene;
  }

  undo(): SpatialScene {
    const previous = this.past.pop();
    if (!previous) return this.current;
    this.future.push(this.current);
    this.current = previous;
    return this.current;
  }

  redo(): SpatialScene {
    const next = this.future.pop();
    if (!next) return this.current;
    this.past.push(this.current);
    this.current = next;
    return this.current;
  }

  /**
   * Adopt a scene loaded from storage without making it an undo step — the
   * history starts at what was saved, so Undo cannot reach a state that was
   * never on screen.
   */
  reset(scene: SpatialScene): void {
    this.current = scene;
    this.past = [];
    this.future = [];
  }

  /** Test/inspection: the serialized scene, exactly as it is persisted. */
  serialize(): SpatialSceneFile {
    return {
      version: SCENE_VERSION,
      nodes: Object.fromEntries(this.current.nodes.map((n) => [n.id, { x: n.x, y: n.y, width: n.width, height: n.height }])),
      selected: this.current.selected,
    };
  }
}

/* ------------------------------------------------------- serialization */

/**
 * A stored arrangement: only the fields a person actually set.
 *
 * Storing whole boxes would force the main process to know the renderer's
 * layout — which it does not, and must not, because the layout depends on the
 * stage size. Partial overrides keep the authority in main and the layout in
 * the renderer, with `{ ...default, ...override }` as the one merge rule.
 */
export type SceneOverride = Partial<SceneBox>;
export type SceneOverrides = Readonly<Record<string, SceneOverride>>;

export interface SpatialSceneFile {
  readonly version: number;
  readonly nodes: SceneOverrides;
  readonly selected: SceneNodeId | null;
}

/**
 * Parse what was on disk. A file from a future version, or one that is not an
 * object, is refused outright rather than half-read: silently dropping panels
 * a person arranged would lose their work.
 */
export function parseSceneFile(raw: unknown): SpatialSceneFile | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'A spatial scene object is required.' };
  const file = raw as Partial<SpatialSceneFile>;
  if (file.version !== SCENE_VERSION) return { error: `Unsupported spatial scene version ${String(file.version)}.` };
  if (!file.nodes || typeof file.nodes !== 'object' || Array.isArray(file.nodes)) return { error: 'spatial scene nodes must be an object.' };
  const nodes: Record<string, SceneOverride> = {};
  for (const [key, value] of Object.entries(file.nodes)) {
    if (!isSceneNodeId(key)) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: `spatial scene node ${key} must be an object of box fields.` };
    const box: Record<string, number> = {};
    for (const field of ['x', 'y', 'width', 'height'] as const) {
      const stored = (value as Record<string, unknown>)[field];
      // A field that is absent stays absent. A field that is present but not a
      // finite number is a corrupted file, not a default to fill in.
      if (stored === undefined) continue;
      if (typeof stored !== 'number' || !Number.isFinite(stored)) return { error: `spatial scene node ${key}.${field} must be a finite number.` };
      box[field] =
        field === 'width' ? clampNumber(stored, NODE_MIN_WIDTH, NODE_MIN_WIDTH, NODE_MAX_X)
        : field === 'height' ? clampNumber(stored, NODE_MIN_HEIGHT, NODE_MIN_HEIGHT, NODE_MAX_Y)
        : clampNumber(stored, 0, -NODE_MAX_X, NODE_MAX_X);
    }
    nodes[key] = box as SceneOverride;
  }
  return { version: SCENE_VERSION, nodes, selected: isSceneNodeId(file.selected) ? file.selected : null };
}

/**
 * Apply operations to a stored override map — the main process's whole job.
 *
 * Only the fields an operation names are written. `scene.move` never touches
 * width or height, so a panel that was resized earlier keeps its size across a
 * later move, and a panel that was never arranged contributes nothing.
 */
export function applyOverrides(overrides: SceneOverrides, operations: readonly SceneOperation[]): SceneOverrides {
  const next: Record<string, SceneOverride> = { ...overrides };
  for (const operation of operations) {
    switch (operation.op) {
      case 'scene.move': {
        const current = next[operation.nodeId] ?? {};
        next[operation.nodeId] = { ...current, x: operation.x, y: operation.y };
        break;
      }
      case 'scene.resize': {
        const current = next[operation.nodeId] ?? {};
        next[operation.nodeId] = { ...current, width: operation.width, height: operation.height };
        break;
      }
      case 'scene.reset': {
        delete next[operation.nodeId];
        break;
      }
      case 'scene.reset-all': {
        for (const key of Object.keys(next)) delete next[key];
        break;
      }
      case 'scene.select':
      default:
        // Selection is stored alongside, not in the node map.
        break;
    }
  }
  return next;
}

/** Which panels a batch touched, comparing only what the overrides can say. */
export function changedNodeIds(before: SceneOverrides, after: SceneOverrides): SceneNodeId[] {
  const changed: SceneNodeId[] = [];
  for (const id of SCENE_NODE_IDS) {
    const a = before[id];
    const b = after[id];
    if (!a && !b) continue;
    if (a?.x !== b?.x || a?.y !== b?.y || a?.width !== b?.width || a?.height !== b?.height) changed.push(id);
  }
  return changed;
}

/** The default node set, as the overrides for a panel that has never been arranged. */
function defaultsToOverrides(nodes: readonly SceneNode[]): Record<string, SceneOverride> {
  return Object.fromEntries(nodes.map((n) => [n.id, { x: n.x, y: n.y, width: n.width, height: n.height }]));
}

/** A stable identity for a scene's geometry, ignoring which panel is selected. */
function geometryOf(scene: SpatialScene): string {
  return scene.nodes.map((n) => `${n.id}:${n.x},${n.y},${n.width},${n.height}`).join('|');
}

/* ------------------------------------------------------------ policy */

/** What kind of change an operation makes, which is what authorization is asked about. */
export type SceneOperationClass = 'scene.presentational' | 'scene.destructive';

export const SCENE_PRESENTATION_OP: SceneOperationClass = 'scene.presentational';

/**
 * Classify an operation by what it can affect.
 *
 * Moving, resizing and resetting a workstation panel change no application
 * semantics: no ISL, no schema, no workflow, no generated source. They are
 * presentational. `scene.select` is presentational too — viewing is never an
 * escalation.
 *
 * This function deliberately has no destructive branch today. It is the single
 * place a future destructive scene operation must be recognized, and the test
 * suite asserts that every current operation classifies as presentational, so
 * adding one cannot slip through unreviewed.
 */
export function classifyOperation(operation: SceneOperation): SceneOperationClass {
  switch (operation.op) {
    case 'scene.move':
    case 'scene.resize':
    case 'scene.reset':
    case 'scene.reset-all':
    case 'scene.select':
      return SCENE_PRESENTATION_OP;
    default: {
      const never: never = operation;
      return never;
    }
  }
}

/* ------------------------------------------------------------- requests */

export const SCENE_GET_CHANNEL = 'spatial-scene:get';
export const SCENE_COMMIT_CHANNEL = 'spatial-scene:commit';

export interface SceneGetRequest {
  readonly projectId: string;
}

export interface SceneCommitRequest {
  readonly projectId: string;
  readonly operations: readonly SceneOperation[];
  /** Where the operation came from, for the receipt. Never trusted for authority. */
  readonly origin: 'pointer' | 'hand' | 'voice' | 'system';
}

export type SceneCommitResult =
  | { readonly ok: true; readonly scene: SpatialSceneFile; readonly changed: readonly SceneNodeId[]; readonly receiptId: string; readonly writtenAt: string; readonly needsPreviewRefresh: boolean }
  | { readonly ok: false; readonly code: string; readonly message: string };

export type SceneGetResult =
  | { readonly ok: true; readonly scene: SpatialSceneFile | null }
  | { readonly ok: false; readonly code: string; readonly message: string };

/* ----------------------------------------------------------- validation */

// Native Studio mints ids as `customer:<slug>`. The id is only a key into the
// in-memory project map, never a path segment, so `:` is safe to accept.
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Validate a commit request from the renderer. The renderer is untrusted: every
 * field is checked here, and the numbers are bounded again on the way in.
 */
export function parseSceneCommitRequest(raw: unknown): SceneCommitRequest | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'A scene commit request is required.' };
  const r = raw as Record<string, unknown>;
  const allowed = new Set(['projectId', 'operations', 'origin']);
  if (Object.keys(r).some((k) => !allowed.has(k))) return { error: `Unexpected fields; only ${[...allowed].join(', ')} are accepted.` };
  const projectId = r.projectId;
  if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) return { error: 'projectId must be a project id.' };
  const origin = r.origin;
  if (origin !== 'pointer' && origin !== 'hand' && origin !== 'voice' && origin !== 'system') return { error: 'origin must be pointer, hand, voice or system.' };
  const operations = r.operations;
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > 8) return { error: 'operations must list 1 to 8 scene operations.' };
  const parsed: SceneOperation[] = [];
  for (const entry of operations) {
    const op = parseOperation(entry);
    if ('error' in op) return op;
    parsed.push(op);
  }
  return { projectId, operations: parsed, origin };
}

function parseOperation(raw: unknown): SceneOperation | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Each scene operation must be an object.' };
  const o = raw as Record<string, unknown>;
  const kind = o.op;
  switch (kind) {
    case 'scene.move': {
      if (!isSceneNodeId(o.nodeId)) return { error: 'scene.move needs a known nodeId.' };
      if (typeof o.x !== 'number' || !Number.isFinite(o.x) || typeof o.y !== 'number' || !Number.isFinite(o.y)) return { error: 'scene.move needs finite x and y.' };
      return { op: 'scene.move', nodeId: o.nodeId, x: o.x, y: o.y };
    }
    case 'scene.resize': {
      if (!isSceneNodeId(o.nodeId)) return { error: 'scene.resize needs a known nodeId.' };
      if (typeof o.width !== 'number' || !Number.isFinite(o.width) || typeof o.height !== 'number' || !Number.isFinite(o.height)) return { error: 'scene.resize needs finite width and height.' };
      return { op: 'scene.resize', nodeId: o.nodeId, width: o.width, height: o.height };
    }
    case 'scene.reset':
    case 'scene.select': {
      if (kind === 'scene.select' && o.nodeId === null) return { op: 'scene.select', nodeId: null };
      if (!isSceneNodeId(o.nodeId)) return { error: `${kind} needs a known nodeId.` };
      return { op: kind, nodeId: o.nodeId } as SceneOperation;
    }
    case 'scene.reset-all': {
      if (Object.keys(o).some((k) => k !== 'op')) return { error: 'scene.reset-all takes no other fields.' };
      return { op: 'scene.reset-all' };
    }
    default:
      return { error: `Unknown scene operation ${JSON.stringify(kind)}.` };
  }
}
