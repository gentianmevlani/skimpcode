export interface AstRepairSlice {
  readonly file: string;
  readonly targetLine: number;
  readonly targetCol: number;
  readonly ownerComponent: string | null;
  readonly sliceStartLine: number;
  readonly sliceEndLine: number;
  readonly jsxSnippet: string;
}

export function extractAstSliceFromLoc(
  sourceLoc: string,
  rootDir?: string,
  maxSnippetLines?: number,
): Promise<AstRepairSlice | null>;
