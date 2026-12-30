export type CallerQuery =
  | { readonly valid: true; readonly symbol: string; readonly path: string | null; readonly mode?: 'references' | 'definition' | 'affected-tests' }
  | { readonly valid: false };

export function parseCallerQuery(prompt: string): CallerQuery | null;
export function sourcePath(path: string): boolean;
