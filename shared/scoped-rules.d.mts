export interface ParsedRuleFrontmatter {
  readonly paths: string[];
  readonly alwaysApply: boolean;
  readonly description: string;
  readonly body: string;
}

export interface RepositoryRule extends ParsedRuleFrontmatter {
  readonly file: string;
}

export interface MatchedRepositoryRule extends RepositoryRule {
  readonly matchedFiles: string[];
}

export function parseRuleFrontmatter(text: string): ParsedRuleFrontmatter;
export function compileGlob(pattern: string): RegExp | null;
export function globMatches(pattern: string, relPath: string): boolean;
export function loadRepositoryRules(root: string): RepositoryRule[];
export function matchScopedRules(
  root: string,
  touchedFiles?: readonly string[],
  opts?: { readonly includeAlways?: boolean; readonly maxBytes?: number },
): MatchedRepositoryRule[];
export function formatScopedRulesBlock(matchedRules: readonly MatchedRepositoryRule[]): string;
