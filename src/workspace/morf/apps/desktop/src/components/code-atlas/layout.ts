// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
/**
 * Pure helpers for the code atlas (ported from VibeCheck WikiCode's Atlas).
 *
 * Everything here is deterministic and free of three.js and the DOM so it can be
 * unit-tested: the layout math upstream used, the colour scales for blast radius,
 * fog, and churn heat, file → module resolution, timeline heat, and the fade of
 * live agent activity.
 */
import type { AtlasData, AtlasFog, AtlasModule, AtlasRoute, AtlasTimeline } from '../../../shared/code-atlas';

export type Vec3 = readonly [number, number, number];

/* ------------------------------------------------------------------ layout */

/** Radius of the module cloud; upstream: `3 + modules * 0.12`. */
export function moduleSpread(count: number): number {
  return 3 + Math.max(0, count) * 0.12;
}

/**
 * Module positions on a squashed Fibonacci sphere, exactly as upstream laid them
 * out (y halved so the cloud reads as a galaxy rather than a ball).
 */
export function modulePositions(count: number): Vec3[] {
  const out: Vec3[] = [];
  if (count <= 0) return out;
  const spread = moduleSpread(count);
  for (let i = 0; i < count; i++) {
    const phi = Math.acos(-1 + (2 * i + 1) / count);
    const theta = Math.sqrt(count * Math.PI) * phi;
    out.push([
      spread * Math.cos(theta) * Math.sin(phi),
      spread * Math.cos(phi) * 0.5,
      spread * Math.sin(theta) * Math.sin(phi),
    ]);
  }
  return out;
}

/** Sphere radius by symbol count; upstream: `0.2 + (symbols / max) * 0.6`. */
export function moduleRadius(symbols: number, maxSymbols: number): number {
  const max = Math.max(1, maxSymbols);
  const s = Math.max(0, Math.min(symbols, max));
  return 0.2 + (s / max) * 0.6;
}

/** Centroid of a set of points (origin for an empty set). */
export function centroid(points: readonly Vec3[]): Vec3 {
  if (points.length === 0) return [0, 0, 0];
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  return [x / points.length, y / points.length, z / points.length];
}

/** Shell radius for a module's files in the drill-down. */
export function fileShellRadius(moduleSize: number, fileCount: number): number {
  return moduleSize * 1.6 + 0.6 + Math.sqrt(Math.max(0, fileCount)) * 0.09;
}

/** File nodes on an even Fibonacci shell around the module centre. Deterministic. */
export function filePositions(count: number, center: Vec3, radius: number): Vec3[] {
  const out: Vec3[] = [];
  if (count <= 0) return out;
  if (count === 1) return [[center[0], center[1] + radius, center[2]]];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    out.push([center[0] + Math.cos(theta) * r * radius, center[1] + y * radius, center[2] + Math.sin(theta) * r * radius]);
  }
  return out;
}

/** Small deterministic offset (replaces upstream's Math.random jitter for route waypoints). */
export function jitter(i: number, scale = 0.3): Vec3 {
  const h = (n: number) => {
    const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
    return s - Math.floor(s) - 0.5;
  };
  return [h(i + 1) * scale, h(i + 101) * scale * 0.66, h(i + 211) * scale];
}

/** Seeded PRNG (mulberry32) so the star field is the same on every mount. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* --------------------------------------------------------- file resolution */

export interface FileIndex {
  /** Normalised repo-relative path → module id. */
  readonly moduleOf: ReadonlyMap<string, string>;
  /** Module id or name → module. */
  readonly modules: ReadonlyMap<string, AtlasModule>;
}

export function normalisePath(p: string): string {
  let s = p.replace(/\\/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  return s.replace(/\/+/g, '/');
}

export function buildFileIndex(data: Pick<AtlasData, 'modules'> | null): FileIndex {
  const moduleOf = new Map<string, string>();
  const modules = new Map<string, AtlasModule>();
  if (data) {
    for (const m of data.modules) {
      modules.set(m.id, m);
      if (!modules.has(m.name)) modules.set(m.name, m);
      for (const f of m.files) moduleOf.set(normalisePath(f), m.id);
    }
  }
  return { moduleOf, modules };
}

/**
 * The drawn file a path refers to: exact repo-relative match first, then the
 * longest repo-relative suffix of an absolute (or differently rooted) path.
 */
export function resolveFile(index: FileIndex, path: string): string | null {
  const p = normalisePath(path);
  if (index.moduleOf.has(p)) return p;
  const parts = p.split('/').filter(Boolean);
  for (let k = 1; k < parts.length; k++) {
    const suffix = parts.slice(k).join('/');
    if (index.moduleOf.has(suffix)) return suffix;
  }
  return null;
}

export function moduleOfFile(index: FileIndex, path: string): string | null {
  const f = resolveFile(index, path);
  return f ? (index.moduleOf.get(f) ?? null) : null;
}

/** A module referenced by id or by name (edges and routes may use either). */
export function resolveModuleId(index: FileIndex, ref: string): string | null {
  return index.modules.get(ref)?.id ?? null;
}

export function shortPath(file: string, segments = 2): string {
  const parts = normalisePath(file).split('/').filter(Boolean);
  return parts.slice(-segments).join('/');
}

export function baseName(file: string): string {
  const parts = normalisePath(file).split('/');
  return parts[parts.length - 1] || file;
}

/* ------------------------------------------------------------- blast radius */

export const RISK_COLORS = {
  critical: '#dc2626',
  high: '#f97316',
  medium: '#eab308',
  low: '#22d3ee',
  safe: '#22c55e',
} as const;

export type RiskBand = keyof typeof RISK_COLORS;

/**
 * The band a risk label falls in. The code map labels by depth
 * (WILL_BREAK / LIKELY_AFFECTED / MAY_NEED_TESTING); upstream's own bands pass
 * through; anything else is banded by depth.
 */
export function riskBand(risk: string, depth: number): RiskBand {
  const r = risk.trim().toUpperCase();
  if (r === 'WILL_BREAK' || r === 'CRITICAL') return 'critical';
  if (r === 'LIKELY_AFFECTED' || r === 'HIGH') return 'high';
  if (r === 'MAY_NEED_TESTING' || r === 'MEDIUM') return 'medium';
  if (r === 'LOW') return 'low';
  if (r === 'SAFE') return 'safe';
  if (depth <= 1) return 'critical';
  if (depth === 2) return 'high';
  if (depth === 3) return 'medium';
  return 'low';
}

const BAND_SCORE: Record<RiskBand, number> = { critical: 85, high: 60, medium: 35, low: 20, safe: 5 };

/** 0–100 risk score of one impacted symbol, for the module-level "worst risk" colouring. */
export function riskScore(risk: string, depth: number): number {
  return BAND_SCORE[riskBand(risk, depth)];
}

/** Upstream's score → colour thresholds. */
export function riskScoreColor(score: number): string {
  if (score >= 70) return RISK_COLORS.critical;
  if (score >= 50) return RISK_COLORS.high;
  if (score >= 30) return RISK_COLORS.medium;
  if (score >= 15) return RISK_COLORS.low;
  return RISK_COLORS.safe;
}

export function riskColor(risk: string, depth: number): string {
  return RISK_COLORS[riskBand(risk, depth)];
}

export interface ImpactLike {
  readonly impacted: readonly { readonly file: string; readonly depth: number; readonly risk: string }[];
  readonly files: readonly string[];
}

export interface ImpactShape {
  /** Worst risk score per affected module. */
  readonly moduleRisk: ReadonlyMap<string, number>;
  /** Shallowest depth per affected drawn file (0 = origin). */
  readonly fileDepth: ReadonlyMap<string, { depth: number; risk: string }>;
  readonly originModule: string | null;
  readonly maxDepth: number;
}

export function impactShape(index: FileIndex, impact: ImpactLike, originFile: string | null): ImpactShape {
  const moduleRisk = new Map<string, number>();
  const fileDepth = new Map<string, { depth: number; risk: string }>();
  let maxDepth = 0;
  const originModule = originFile ? moduleOfFile(index, originFile) : null;
  if (originModule) moduleRisk.set(originModule, 100);
  const origin = originFile ? resolveFile(index, originFile) : null;
  if (origin) fileDepth.set(origin, { depth: 0, risk: 'origin' });
  for (const n of impact.impacted) {
    maxDepth = Math.max(maxDepth, n.depth);
    const f = resolveFile(index, n.file);
    if (!f) continue;
    const mod = index.moduleOf.get(f);
    if (mod) {
      const score = riskScore(n.risk, n.depth);
      if (score > (moduleRisk.get(mod) ?? -1)) moduleRisk.set(mod, score);
    }
    const prev = fileDepth.get(f);
    if (!prev || n.depth < prev.depth) fileDepth.set(f, { depth: n.depth, risk: n.risk });
  }
  // Files reported without a symbol row still count as touched by the blast.
  for (const raw of impact.files) {
    const f = resolveFile(index, raw);
    if (!f || fileDepth.has(f)) continue;
    fileDepth.set(f, { depth: Math.max(1, maxDepth), risk: '' });
    const mod = index.moduleOf.get(f);
    if (mod && !moduleRisk.has(mod)) moduleRisk.set(mod, BAND_SCORE.low);
  }
  return { moduleRisk, fileDepth, originModule, maxDepth };
}

/* -------------------------------------------------------------------- fog */

export const FOG_COLORS = {
  bright: '#22c55e',
  clear: '#86efac',
  partial: '#fbbf24',
  dim: '#f97316',
  dark: '#991b1b',
} as const;

export type FogLevel = keyof typeof FOG_COLORS;

/**
 * A file or module the fog report has no entry for (JSON, YAML, other files the
 * code graph does not parse). Missing evidence is not light: it draws grey.
 */
export const FOG_NOT_ASSESSED = '#64748b';

/** 0 lit … 1 dark → upstream's 0–100 visibility. */
export function fogVisibility(darkness: number): number {
  const d = Math.max(0, Math.min(1, Number.isFinite(darkness) ? darkness : 1));
  return Math.round((1 - d) * 100);
}

export function fogLevel(visibility: number): FogLevel {
  if (visibility >= 80) return 'bright';
  if (visibility >= 60) return 'clear';
  if (visibility >= 40) return 'partial';
  if (visibility >= 20) return 'dim';
  return 'dark';
}

export function fogColor(visibility: number): string {
  return FOG_COLORS[fogLevel(visibility)];
}

/** Upstream's sphere opacity under fog: `0.15 + visibility * 0.85`. */
export function fogOpacity(visibility: number): number {
  return 0.15 + (Math.max(0, Math.min(100, visibility)) / 100) * 0.85;
}

export interface ModuleFog {
  readonly moduleId: string;
  /** Mean darkness of the module's reported files, 0–1. */
  readonly darkness: number;
  readonly visibility: number;
  readonly files: number;
  readonly reasons: Readonly<Record<string, number>>;
}

/** Fog per module: mean darkness of its files the report covers. */
export function fogByModule(index: FileIndex, fog: AtlasFog): Map<string, ModuleFog> {
  const acc = new Map<string, { sum: number; n: number; reasons: Record<string, number> }>();
  for (const f of fog.files) {
    const mod = moduleOfFile(index, f.file);
    if (!mod) continue;
    const a = acc.get(mod) ?? { sum: 0, n: 0, reasons: {} };
    a.sum += Math.max(0, Math.min(1, f.darkness));
    a.n += 1;
    for (const r of f.reasons) a.reasons[r] = (a.reasons[r] ?? 0) + 1;
    acc.set(mod, a);
  }
  const out = new Map<string, ModuleFog>();
  for (const [moduleId, a] of acc) {
    const darkness = a.n ? a.sum / a.n : 1;
    out.set(moduleId, { moduleId, darkness, visibility: fogVisibility(darkness), files: a.n, reasons: a.reasons });
  }
  return out;
}

export function fogByFile(index: FileIndex, fog: AtlasFog): Map<string, number> {
  const out = new Map<string, number>();
  for (const f of fog.files) {
    const file = resolveFile(index, f.file);
    if (file) out.set(file, Math.max(0, Math.min(1, f.darkness)));
  }
  return out;
}

/* ------------------------------------------------------------ time travel */

export type TimelineCommit = AtlasTimeline['commits'][number];

/** Oldest first, so the scrubber reads left (past) to right (now). */
export function sortCommits(commits: readonly TimelineCommit[]): TimelineCommit[] {
  return commits
    .map((c, i) => ({ c, i, t: Date.parse(c.date) }))
    .sort((a, b) => (Number.isFinite(a.t) && Number.isFinite(b.t) && a.t !== b.t ? a.t - b.t : b.i - a.i))
    .map((x) => x.c);
}

/** Upstream heat scale: indigo (cold) → cyan → yellow → orange → red (hot). */
export function heatColor(score: number): string {
  if (score >= 80) return '#ef4444';
  if (score >= 60) return '#f97316';
  if (score >= 40) return '#eab308';
  if (score >= 20) return '#22d3ee';
  return '#6366f1';
}

/**
 * Module heat at one commit: touched files from the commits up to and including
 * `idx`, decayed by `decay` per commit back, over `window` commits, scaled 0–100.
 */
export function timelineHeat(
  index: FileIndex,
  commits: readonly TimelineCommit[],
  idx: number,
  decay = 0.6,
  window = 8,
): Map<string, number> {
  const raw = new Map<string, number>();
  if (idx < 0 || idx >= commits.length) return raw;
  for (let j = idx; j >= 0 && j > idx - window; j--) {
    const w = Math.pow(decay, idx - j);
    for (const file of commits[j]!.files) {
      const mod = moduleOfFile(index, file);
      if (mod) raw.set(mod, (raw.get(mod) ?? 0) + w);
    }
  }
  let max = 0;
  for (const v of raw.values()) max = Math.max(max, v);
  const out = new Map<string, number>();
  if (max <= 0) return out;
  for (const [k, v] of raw) out.set(k, Math.round((v / max) * 100));
  return out;
}

export interface TimelineSummary {
  readonly hotspots: readonly { moduleId: string; touches: number; score: number }[];
  readonly cold: readonly string[];
}

/** Hotspots (most touched files over the window) and cold spots (never touched). */
export function timelineSummary(index: FileIndex, commits: readonly TimelineCommit[]): TimelineSummary {
  const touches = new Map<string, number>();
  for (const c of commits) {
    for (const file of c.files) {
      const mod = moduleOfFile(index, file);
      if (mod) touches.set(mod, (touches.get(mod) ?? 0) + 1);
    }
  }
  let max = 0;
  for (const v of touches.values()) max = Math.max(max, v);
  const hotspots = [...touches.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([moduleId, n]) => ({ moduleId, touches: n, score: max ? Math.round((n / max) * 100) : 0 }));
  const cold: string[] = [];
  const seen = new Set<string>();
  for (const m of index.modules.values()) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    if (!touches.has(m.id)) cold.push(m.id);
  }
  return { hotspots, cold };
}

/* -------------------------------------------------------- agent activity */

export type Verdict = 'allow' | 'ask' | 'deny';

export const ACTIVITY_WINDOW_MS = 120_000;

export const ACTIVITY_COLORS: Record<Verdict, string> = {
  deny: '#ef4444',
  ask: '#f59e0b',
  allow: '#f2f0eb',
};

/** 1 when it just happened, fading linearly to 0 over the window (~2 min). */
export function activityStrength(at: number, now: number, windowMs = ACTIVITY_WINDOW_MS): number {
  if (!Number.isFinite(at)) return 0;
  const age = now - at;
  if (age <= 0) return 1;
  if (age >= windowMs) return 0;
  return 1 - age / windowMs;
}

const SEVERITY: Record<Verdict, number> = { allow: 0, ask: 1, deny: 2 };

export interface ActivityMark {
  /** Newest event time for this node. */
  readonly at: number;
  /** Most severe verdict still glowing on this node. */
  readonly verdict: Verdict;
}

export interface ActivityMarks {
  readonly modules: ReadonlyMap<string, ActivityMark>;
  readonly files: ReadonlyMap<string, ActivityMark>;
}

/**
 * Which drawn modules and files light up, and in what verdict. A deny or ask stays
 * the node's colour while it is still glowing, even if a newer allow lands on it.
 */
export function aggregateActivity(
  index: FileIndex,
  activity: readonly { file: string; at: number; verdict: Verdict }[],
  now: number,
  windowMs = ACTIVITY_WINDOW_MS,
): ActivityMarks {
  const modules = new Map<string, ActivityMark>();
  const files = new Map<string, ActivityMark>();
  const merge = (map: Map<string, ActivityMark>, key: string, at: number, verdict: Verdict) => {
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { at, verdict });
      return;
    }
    map.set(key, {
      at: Math.max(prev.at, at),
      verdict: SEVERITY[verdict] > SEVERITY[prev.verdict] ? verdict : prev.verdict,
    });
  };
  for (const a of activity) {
    if (activityStrength(a.at, now, windowMs) <= 0) continue;
    const f = resolveFile(index, a.file);
    if (!f) continue;
    const mod = index.moduleOf.get(f);
    merge(files, f, a.at, a.verdict);
    if (mod) merge(modules, mod, a.at, a.verdict);
  }
  return { modules, files };
}

/* ------------------------------------------------------------------ GPS */

export interface RouteShape {
  /** Modules the route passes through (resolved ids). */
  readonly moduleIds: ReadonlySet<string>;
  /** One entry per step, in order: its drawn file and module, or null when the step is not drawn. */
  readonly steps: readonly { readonly file: string | null; readonly moduleId: string | null }[];
}

/** Where a route sits on the drawing. Steps in files left out of it stay in order, as null. */
export function routeShape(index: FileIndex, route: Pick<AtlasRoute, 'steps' | 'modules'>): RouteShape {
  const moduleIds = new Set<string>();
  for (const ref of route.modules) {
    const id = resolveModuleId(index, ref);
    if (id) moduleIds.add(id);
  }
  const steps = route.steps.map((s) => {
    const file = s.file ? resolveFile(index, s.file) : null;
    const moduleId = file ? (index.moduleOf.get(file) ?? null) : null;
    if (moduleId) moduleIds.add(moduleId);
    return { file, moduleId };
  });
  return { moduleIds, steps };
}

/** The drawn files among a commit's paths. */
export function touchedFiles(index: FileIndex, files: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of files) {
    const f = resolveFile(index, raw);
    if (f) out.add(f);
  }
  return out;
}

/** "a → b", "a -> b", "from a to b", or "a to b". */
export function parseRouteQuery(query: string): { from: string; to: string } | null {
  const q = query.trim();
  if (!q) return null;
  const arrow = q.split(/\s*(?:→|->|=>)\s*/);
  if (arrow.length === 2 && arrow[0] && arrow[1]) return { from: arrow[0].trim(), to: arrow[1].trim() };
  const m = /^(?:from\s+)?(.+?)\s+to\s+(.+)$/i.exec(q);
  if (m && m[1] && m[2]) return { from: m[1].trim(), to: m[2].trim() };
  return null;
}
