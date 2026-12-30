import type { Fixture, Entry, Evidence, Program, Operation } from './api.js';
type Step = { op: Operation; trigger: string };
type Input = Fixture & { index: Entry[]; check: (html: string) => Promise<Evidence> };
export interface SequenceEntry {
  record: {
    kind: 'ISLX.SequenceOp/1';
    steps: [Step, Step];
    pre: string[];
    mid: string[];
    widths: number[];
    source: string;
  };
  hash: string;
}
export function captureSequence(input: Input & { steps: [Step, Step] }): Promise<SequenceEntry>;
export function repairSequence(input: Input & { entry: SequenceEntry; limit?: number }): Promise<{
  accepted: boolean;
  reason: string;
  program: Program;
  html: string;
  facts: Evidence;
  history: (Step & { errors: string[]; transpose: boolean; passed: boolean; blocked?: boolean })[];
}>;
