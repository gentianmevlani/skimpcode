import type { Fixture, Entry, Evidence, Program, Operation } from './api.js';
export function repairTransaction(
  input: Fixture & { index: Entry[]; check: (html: string) => Promise<Evidence>; limit?: number },
): Promise<{
  accepted: boolean;
  program: Program;
  html: string;
  facts: Evidence;
  history: { op: Operation; trigger: string; errors: string[] }[];
}>;
