// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * What the stage tells Jargonaut about itself: the open workspace, its sections and what is selected.
 *
 * Names, ids and types only. A record's title, a customer's name or an amount is a row value and never
 * appears here, so the same context can ride on the model fallback and on the voice call. The HUD adds
 * the selected record's label locally (`stageContextLine`'s second argument) and nothing else does.
 *
 * Pure: no React, no Electron, no I/O. The scene is computed in the renderer (scene.ts `sceneOf`) and
 * passed in; main re-validates the whole thing with `sanitizeStageContext` because the renderer is untrusted.
 */
import { COMPONENT_TYPES, type AdaptiveWorkspace, type ComponentType, type ProjectCapabilities } from './adaptive-workspace.js';

export const SCENE_KINDS = ['morning', 'pipeline', 'compare', 'overview'] as const;
export type SceneKind = (typeof SCENE_KINDS)[number];
export const SCENE_LABEL: Record<SceneKind, string> = { morning: 'Schedule', pipeline: 'Pipeline', compare: 'Compare', overview: 'Overview' };

/** Sections named in a context. The workspace grammar rarely reaches this; it bounds the prompt. */
export const MAX_CONTEXT_SECTIONS = 8;
/** Identifiers only: anything with spaces or punctuation beyond these is not an id this app made (it may be a name). */
const ID = /^[\w.:-]{1,80}$/;

export interface StageSection { readonly id: string; readonly type: ComponentType; readonly title: string; readonly entity: string }

/** The Mac app Jargonaut was summoned from, as the owner last asked to see it (shared/native-mac-api.ts). Never read unasked. */
export interface StageNativeMacContext {
  readonly appName: string | null;
  readonly bundleId: string | null;
  readonly windowTitle: string | null;
  readonly selectedText: string;
  readonly focusedRole: string | null;
  readonly canTypeHere: boolean;
}

export interface StageContext {
  readonly projectId: string;
  readonly projectName: string;
  /** Where the rows come from: labeled sample data, or the project's running app. Null until capabilities load. */
  readonly dataKind: 'fixture' | 'app' | null;
  readonly workspace: { readonly id: string; readonly name: string; readonly scene: SceneKind } | null;
  readonly sections: readonly StageSection[];
  /** The selected section; `recordId` is an id, never the record's title. */
  readonly selected: { readonly componentId: string; readonly title: string; readonly entity: string; readonly recordId: string | null } | null;
  readonly nativeMac?: StageNativeMacContext | null;
}

/** What the session holds that the context reads (a structural slice of SessionState, so shared/ stays free of src/). */
export interface StageState { readonly workspace: AdaptiveWorkspace | null; readonly caps: ProjectCapabilities | null }

/** The context for a session's current state. No workspace (or no scene for it) is an empty stage. */
export function stageContext(
  project: { readonly id: string; readonly name: string },
  s: StageState,
  scene: SceneKind | null,
  nativeMac?: StageNativeMacContext | null,
): StageContext {
  const head = { projectId: project.id, projectName: project.name, dataKind: s.caps?.dataKind ?? null, ...(nativeMac ? { nativeMac } : {}) };
  const ws = s.workspace;
  if (!ws || !scene) return { ...head, workspace: null, sections: [], selected: null };
  const picked = ws.components.slice(0, MAX_CONTEXT_SECTIONS);
  const sel = ws.selected ? ws.components.find((c) => c.id === ws.selected!.componentId) : undefined;
  // A selection past the cap still has to be describable: it takes the last slot.
  if (sel && !picked.includes(sel)) picked[MAX_CONTEXT_SECTIONS - 1] = sel;
  return {
    ...head,
    workspace: { id: ws.id, name: ws.name, scene },
    sections: picked.map((c) => ({ id: c.id, type: c.type, title: c.title, entity: c.dataSource })),
    // A record key that is not id-shaped may be a natural value (a name, an email): the voice call and the model never get it.
    selected: sel && ws.selected ? { componentId: sel.id, title: sel.title, entity: sel.dataSource, recordId: ws.selected.recordId && ID.test(ws.selected.recordId) ? ws.selected.recordId : null } : null,
  };
}

export interface ContextPart { readonly text: string; readonly strong?: boolean }

/**
 * The HUD's one line as parts, so the scene and the selection can stay emphasised.
 * `recordLabel` (the selected record's title) is the only row value, and only the HUD passes it.
 */
export function stageContextParts(c: StageContext, recordLabel?: string | null): readonly ContextPart[] {
  // Nothing to say when no project view is open: "No workspace open" read as an error to a bakery owner, who always has
  // their business open (real app, 2026-11-17). Models still get "no workspace is open" (stageContextPrompt).
  if (!c.workspace) return [];
  const parts: ContextPart[] = [{ text: 'In ' }, { text: SCENE_LABEL[c.workspace.scene], strong: true }];
  const sel = c.selected;
  const label = recordLabel?.trim();
  if (sel) {
    if (label) parts.push({ text: ' · ' }, { text: label, strong: true }, { text: ' selected' });
    else if (sel.recordId) parts.push({ text: ' · a record in ' }, { text: sel.title, strong: true }, { text: ' selected' });
    else parts.push({ text: ' · ' }, { text: sel.title, strong: true }, { text: ' selected' });
  }
  if (c.dataKind) parts.push({ text: c.dataKind === 'fixture' ? ' · sample data' : ' · live app' });
  return parts;
}

/** 'In Pipeline · Kitchen remodel selected · sample data'. Without a label (voice) the record stays unnamed. */
export function stageContextLine(c: StageContext, recordLabel?: string | null): string {
  return stageContextParts(c, recordLabel).map((p) => p.text).join('');
}

/** For models: names, ids and types as quoted data. The project name is left out (not needed to place a view). */
export function stageContextPrompt(c: StageContext): string {
  const q = (s: string) => JSON.stringify(s);
  const withMac = (lines: string[]): string => {
    const m = c.nativeMac;
    if (m?.appName) {
      lines.push(`Mac app Jargonaut was opened from: ${q(m.appName)}${m.windowTitle ? `, window ${q(m.windowTitle)}` : ''}.`);
      if (m.selectedText) lines.push(`Selected there: ${q(m.selectedText)}.`);
      if (m.focusedRole) lines.push(`Focused there: ${m.focusedRole}${m.canTypeHere ? ' (accepts typing)' : ''}.`);
    }
    return lines.join('\n');
  };
  if (!c.workspace) return withMac(['Stage: no workspace is open.']);
  const data = c.dataKind === 'fixture' ? 'sample data' : c.dataKind === 'app' ? 'live app data' : 'data source unknown';
  const lines = [`Stage: workspace ${q(c.workspace.name)}, scene ${c.workspace.scene}, ${data}.`, 'Sections (id, type, entity, title):', ...c.sections.map((s) => `- ${s.id}, ${s.type}, ${s.entity}, ${q(s.title)}`)];
  if (c.selected) lines.push(`Selected: ${c.selected.componentId}${c.selected.recordId ? `, record ${c.selected.recordId}` : ''}.`);
  return withMac(lines);
}

// ── Untrusted input (main) ──────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** One line, no control or invisible formatting characters, clamped: a name cannot carry a second instruction on its own line. */
const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * Re-validate a context that came over IPC against what main knows. Strings are clamped to one line; the
 * project id and data kind come from `caps`, not the renderer; a section survives only with a registered
 * component type and an entity this app has and the actor may read; the scene must be a known one; a selection must name a
 * surviving section and takes its title and entity from it. Returns null when `raw` is not an object.
 */
export function sanitizeStageContext(raw: unknown, caps: ProjectCapabilities): StageContext | null {
  if (!isObj(raw)) return null;
  const m = isObj(raw.nativeMac) ? raw.nativeMac : null;
  const opt = (v: unknown, max: number) => line(v, max) || null;
  const nativeMac: StageNativeMacContext | null = m ? {
    appName: opt(m.appName, 80), bundleId: opt(m.bundleId, 120), windowTitle: opt(m.windowTitle, 120),
    selectedText: line(m.selectedText, 500), focusedRole: opt(m.focusedRole, 40), canTypeHere: m.canTypeHere === true,
  } : null;
  const head = { projectId: caps.projectId, projectName: line(raw.projectName, 80), dataKind: caps.dataKind, ...(nativeMac ? { nativeMac } : {}) };
  const none: StageContext = { ...head, workspace: null, sections: [], selected: null };
  const ws = raw.workspace;
  if (!isObj(ws) || typeof ws.id !== 'string' || !ID.test(ws.id) || !(SCENE_KINDS as readonly unknown[]).includes(ws.scene)) return none;
  const sections: StageSection[] = [];
  for (const s of Array.isArray(raw.sections) ? raw.sections : []) {
    if (sections.length >= MAX_CONTEXT_SECTIONS) break;
    if (!isObj(s) || typeof s.id !== 'string' || !ID.test(s.id) || sections.some((x) => x.id === s.id)) continue;
    if (!(COMPONENT_TYPES as readonly unknown[]).includes(s.type)) continue;
    const entity = line(s.entity, 40);
    if (!Object.hasOwn(caps.entities, entity) || !caps.entities[entity]!.read) continue; // the model's entity list leaves unreadable ones out too
    sections.push({ id: s.id, type: s.type as ComponentType, title: line(s.title, 80), entity });
  }
  const picked = isObj(raw.selected) ? raw.selected : null;
  const sel = picked ? sections.find((s) => s.id === picked.componentId) : undefined;
  return {
    ...head,
    workspace: { id: ws.id, name: line(ws.name, 80), scene: ws.scene as SceneKind },
    sections,
    selected: sel && picked ? { componentId: sel.id, title: sel.title, entity: sel.entity, recordId: typeof picked.recordId === 'string' && ID.test(picked.recordId) ? picked.recordId : null } : null,
  };
}
