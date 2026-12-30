export type Section = 'nav' | 'hero' | 'collection' | 'help' | 'announcement' | 'filter';
export interface ProductBrief {
  brand: string;
  language: string;
  palette: { ink: string; paper: string; accent: string };
  kicker: string;
  edition: string;
  section: string;
  help: string;
  landmarks: Record<string, string | [string, string]> & {
    headline: string;
    visual: string;
    'primary-cta': string;
  };
  assets: Array<[string, number, number]>;
  cards: string[];
  alt: string[];
  groups?: string[];
}
export interface LayoutTree {
  order: Section[];
  nav: 'mast' | 'rail';
  hero: 'spread' | 'folio' | 'poster';
  collection: 'grid' | 'index' | 'sheets';
  help: 'notes' | 'sidebar';
  announcement?: 'bar';
  filter?: 'tabs';
  title: 'sans' | 'serif' | 'mono';
  action: 'square' | 'pill' | 'outlined';
  media: 'diptych' | 'stack' | 'frame';
  columns: 'two' | 'three';
}
export type Operation =
  | 'hero.stack-tablet'
  | 'hero.stack-medium'
  | 'hero.center'
  | 'headline.wrap'
  | 'headline.compact'
  | 'nav.wrap'
  | 'action.ink'
  | 'action.space'
  | 'collection.stack'
  | 'media.shrink'
  | 'hero.balance'
  | 'layout.order';
export interface Program {
  tree: LayoutTree;
  edits: Operation[];
}
export interface Evidence {
  passed: boolean;
  views: {
    width: number;
    errors: string[];
    states: { proof: { verdict: string; z3: string; cvc5: string } }[];
  }[];
}
export interface Fixture {
  brief: ProductBrief;
  program: Program;
}
export type Check = (html: string, brief: ProductBrief) => Promise<Evidence>;
export interface Proposal {
  model: string;
  op: Operation;
  trigger: string;
}
export interface RecordEntry extends Proposal {
  admitted: boolean;
  source: string;
  holdout: string;
  evidence: string;
}
export interface Entry {
  record: RecordEntry;
  hash: string;
}
export interface LayoutConstraints {
  before?: [Section, Section][];
  columns?: LayoutTree['columns'];
}
export interface RepairRequest {
  errors: string[];
  allowed: readonly Operation[];
  edits: Operation[];
}
export interface CaptureOptions {
  source: Fixture;
  holdout: Fixture;
  check: Check;
  independent: Check;
  frontier: (request: RepairRequest) => Promise<Proposal>;
}
export interface EditResult {
  accepted: boolean;
  reason: string;
  html?: string;
  next?: Program;
  result?: Evidence;
}
export interface CaptureResult {
  entry: Entry;
  request: RepairRequest;
  proposal: Proposal;
  start: Evidence;
  baseline: Evidence;
  first: EditResult;
  repeat: EditResult;
}
export interface Event {
  origin: 'planner' | 'review' | 'memory' | 'frontier';
  program: Program;
  html: string;
  facts: Evidence;
  op?: Operation;
  trigger?: string;
  accepted: boolean;
  reason?: string;
  rejected?: { html: string; facts: Evidence };
}
export interface Options extends Fixture {
  check: (html: string) => Promise<Evidence>;
  limit?: number;
  observe?: (event: Event) => unknown;
  review: (request: {
    step: number;
    program: Program;
    errors: string[];
    choices: Operation[];
  }) => Promise<Operation>;
}
export interface Solution {
  program: Program;
  html: string;
  facts: Evidence;
  history: Event[];
  passed: boolean;
  escalation?: Entry;
}
export function createFrontendMemory(directory: string): {
  list(): Entry[];
  promote(input: CaptureOptions): Promise<CaptureResult>;
  solve(
    input: Options & { constraints?: LayoutConstraints } & Partial<
        Pick<CaptureOptions, 'frontier' | 'holdout' | 'independent'>
      >,
  ): Promise<Solution>;
};
export function compile(brief: ProductBrief, program: Program): string;
export function operators(brief: ProductBrief): Section[];
export function validate(brief: ProductBrief, tree: LayoutTree): void;
export function programSchema(brief: ProductBrief): Record<string, unknown>;
export const operations: readonly Operation[];
export function constrain(brief: ProductBrief, program: Program, constraints?: LayoutConstraints): Program;
export function applyAtomic(brief: ProductBrief, program: Program, op: Operation): Program;
export function attempt(
  brief: ProductBrief,
  program: Program,
  before: Evidence,
  op: Operation,
  check: (html: string) => Promise<Evidence>,
): Promise<EditResult>;
export function capture(input: CaptureOptions): Promise<CaptureResult>;
export function verified(result: Evidence): boolean;
export function signatures(result: Evidence): string[];
export function digest(input: unknown): string;
export function retrieve(
  index: Entry[],
  errors: string[],
  used?: Operation[],
  admittedOnly?: boolean,
): RecordEntry[];
export function repairLayout(input: Options & { index?: Entry[]; admittedOnly?: boolean }): Promise<Solution>;
