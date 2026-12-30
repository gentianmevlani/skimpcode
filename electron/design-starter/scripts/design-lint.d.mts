export interface DesignToken {
  readonly name: string;
  readonly value: string;
  readonly kind: 'color' | 'space' | 'radius' | 'font' | 'ease' | 'shadow' | 'other';
  readonly file: string;
}

export interface DesignSystemSnapshot {
  readonly web: boolean;
  readonly empty: boolean;
  readonly framework: 'next' | 'astro' | 'svelte' | 'vue' | 'react' | 'html' | null;
  readonly tailwind: boolean;
  readonly tokenFiles: readonly string[];
  readonly tokens: readonly DesignToken[];
  readonly fonts: readonly string[];
  readonly icons: string | null;
  readonly componentDir: string | null;
  readonly components: readonly string[];
  readonly motionManifest: string | null;
  readonly reference: string | null;
  readonly look: string | null;
  readonly globalFocus: boolean;
  readonly globalReducedMotion: boolean;
  readonly imageRules: readonly string[];
  readonly stateFiles: readonly string[];
}

export interface LintViolation {
  readonly ruleId: string;
  readonly severity: 'blocker' | 'warning';
  readonly message: string;
  readonly fix?: string;
  readonly sourceLoc?: string;
  readonly ownerComponent?: string;
}

export function isUiFile(path: string): boolean;
export function readDesignSystem(root: string): DesignSystemSnapshot;
export function lintDesign(input: {
  readonly files: readonly { readonly path: string; readonly before: string | null; readonly after: string }[];
  readonly system: DesignSystemSnapshot;
}): Promise<LintViolation[]>;
