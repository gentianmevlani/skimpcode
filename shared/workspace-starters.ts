export type WorkspaceStarterKind = 'app' | 'family' | 'shop' | 'landing' | 'blank';

export interface WorkspaceStarter {
  readonly slug: string;
  readonly name: string;
  readonly tagline: string;
  readonly category: string;
  readonly kind: WorkspaceStarterKind;
  readonly source: boolean;
  readonly preview?: boolean;
  readonly look?: string;
  /** An app with a picture of its own (`/app-<slug>/card.jpg`). */
  readonly pictured?: boolean;
  /** Other finished pages or pictures of this starter (`dashboard` on a landing; `login`, `app` on a complete app). */
  readonly pages?: readonly string[];
}

export interface WorkspaceStarterResult {
  readonly root: string;
  readonly draft: string;
  readonly fileCount?: number;
  readonly entryFile?: string;
}
