// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * The 3D code atlas (ported from VibeCheck WikiCode's Atlas): plain data the
 * renderer draws with three.js, computed from the repo's code graph and git
 * history in the analysis worker. Static and historical observations only.
 */

export interface AtlasModule {
  /** Stable slug. */
  readonly id: string;
  readonly name: string;
  /** `#rrggbb`, stable per module id. */
  readonly color: string;
  /** Repo-relative paths, most-connected first. */
  readonly files: readonly string[];
  readonly symbols: number;
  readonly lines: number;
  /** Ids of modules this one imports from or calls into. */
  readonly dependencies: readonly string[];
  readonly tags: readonly string[];
  /** 0–100: symbols per file and fan-in/out, as upstream scaled it. */
  readonly complexity: number;
  readonly description: string;
}

export interface AtlasData {
  readonly projectName: string;
  readonly modules: readonly AtlasModule[];
  readonly edges: readonly { readonly from: string; readonly to: string; readonly weight: number }[];
  /** File-level import edges inside the drawn files, for the module drill-down. */
  readonly fileEdges: readonly { readonly from: string; readonly to: string }[];
  readonly totalFiles: number;
  readonly totalSymbols: number;
  /** Files left out of the drawing to keep it legible; counts above still cover them. */
  readonly omittedFiles: number;
}

export interface AtlasSymbol {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly file: string;
  readonly line: number;
}

/** GPS: the shortest dependency path between two symbols or files. */
export interface AtlasRoute {
  readonly from: AtlasSymbol;
  readonly to: AtlasSymbol;
  readonly found: boolean;
  readonly steps: readonly (AtlasSymbol & { readonly via: string /* edge type that reached it */ })[];
  /** Modules the route passes through, in order. */
  readonly modules: readonly string[];
}

/** Fog of war: parts of the map the evidence does not light up. */
export interface AtlasFog {
  readonly files: readonly {
    readonly file: string;
    /** 0 lit … 1 fully dark. */
    readonly darkness: number;
    readonly reasons: readonly ('unreachable' | 'unknown' | 'untested' | 'unchanged-long' | 'parse-error')[];
  }[];
  readonly summary: { readonly dark: number; readonly dim: number; readonly lit: number };
}

/** Time travel: how the map changed over recent history. */
export interface AtlasTimeline {
  readonly ok: boolean;
  readonly reason?: string;
  readonly commits: readonly {
    readonly sha: string;
    readonly date: string;
    readonly author: string;
    readonly subject: string;
    readonly files: readonly string[];
  }[];
}

/** Code archaeology: the history of one symbol's lines. */
export interface AtlasArchaeology {
  readonly ok: boolean;
  readonly reason?: string;
  readonly symbol: AtlasSymbol | null;
  readonly introduced: { readonly sha: string; readonly date: string; readonly author: string; readonly subject: string } | null;
  readonly changes: readonly { readonly sha: string; readonly date: string; readonly author: string; readonly subject: string; readonly added: number; readonly removed: number }[];
  readonly authors: readonly { readonly author: string; readonly commits: number }[];
}
