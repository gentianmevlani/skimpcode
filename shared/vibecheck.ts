/* VibeCheck in Work: what the main process (electron/vibecheck.ts) and the panel (v4/vibecheck.tsx) share, and the
 * plain readings the panel draws from a check. Static evidence only: a quiet check says nothing about whether the app
 * runs, and anything a failed engine would have found is unknown, never clean. */

export type VibeSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export const SEVERITIES: readonly VibeSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];

export interface VibeFinding {
  readonly engine: string;
  readonly rule: string | null;
  readonly severity: VibeSeverity;
  /** Project-relative, `/`-separated. */
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly evidence: string;
  readonly suggestion: string | null;
  readonly confidence: number;
  /** Stable when lines move: engine, rule, file and evidence. */
  readonly fingerprint: string;
  /** Not in the previous full check. False when there was none. */
  readonly isNew: boolean;
}

export interface VibeHealth {
  readonly score: number;
  readonly grade: string;
  readonly dimensions: readonly { readonly key: string; readonly label: string; readonly score: number; readonly findings: number }[];
  readonly reducers: readonly { readonly label: string; readonly count: number }[];
}

export interface VibeFailure {
  readonly engine: string;
  readonly file?: string;
  readonly message: string;
}

export interface VibeResult {
  readonly root: string;
  readonly ranAt: string;
  readonly ms: number;
  readonly files: number;
  /** Too large to read. */
  readonly skipped: number;
  readonly engines: readonly string[];
  readonly failures: readonly VibeFailure[];
  readonly bySeverity: Readonly<Record<VibeSeverity, number>>;
  readonly byEngine: Readonly<Record<string, number>>;
  /** Worst first and capped; `truncated` counts the rest. */
  readonly findings: readonly VibeFinding[];
  readonly truncated: number;
  readonly suppressed: number;
  readonly registryLookups: boolean;
  readonly health: VibeHealth;
  /** Files the last partial check reread; null after a full check. */
  readonly rechecked: number | null;
  readonly newCount: number;
  /** When the full check `isNew` compares with ran; null on a project's first. */
  readonly baselineAt: string | null;
}

/** Advisory over the files one agent turn changed. ShipGate decides release eligibility. */
export type VibeVerdict = 'CLEAR' | 'WARN' | 'BLOCK' | 'UNVERIFIED';
export interface VibeScan {
  readonly verdict: VibeVerdict;
  readonly files: number;
  readonly findings: readonly VibeFinding[];
}

export type RealityKind = 'missing-package' | 'missing-file' | 'missing-export' | 'look-alike' | 'known-bad' | 'undeclared';
export const REALITY_LABEL: Readonly<Record<RealityKind, string>> = {
  'missing-package': 'Package not installed',
  'missing-file': 'File does not exist',
  'missing-export': 'Name not exported',
  'look-alike': 'Look-alike package',
  'known-bad': 'Known bad package',
  undeclared: 'Not in package.json',
};
export interface RealityFinding {
  readonly id: string;
  readonly kind: RealityKind;
  readonly severity: 'high' | 'medium' | 'low';
  readonly file: string;
  readonly line: number;
  readonly specifier: string;
  readonly name: string | null;
  readonly why: string;
  readonly fix: string;
}
export interface RealityReport {
  readonly filesScanned: number;
  readonly importsChecked: number;
  readonly findings: readonly RealityFinding[];
  readonly byKind: Readonly<Record<RealityKind, number>>;
  readonly truncated: boolean;
  readonly failures: readonly string[];
  readonly note: string | null;
}

export interface StructureReport {
  readonly basis: 'workspaces' | 'folders';
  readonly totals: { readonly files: number; readonly lines: number };
  readonly truncated: boolean;
  readonly note: string | null;
  readonly sections: readonly { readonly id: string; readonly name: string; readonly path: string; readonly files: number; readonly lines: number; readonly dependsOn: readonly string[]; readonly usedBy: readonly string[] }[];
  readonly largeFiles: readonly { readonly file: string; readonly lines: number; readonly splitPoints: readonly { readonly name: string; readonly kind: string; readonly line: number; readonly lines: number }[] }[];
  /** Packages that depend on each other in a loop. */
  readonly cycles: readonly (readonly string[])[];
  readonly notes: readonly { readonly id: string; readonly severity: string; readonly title: string; readonly detail?: string }[];
  readonly plan: readonly { readonly id: string; readonly title: string; readonly description: string; readonly priority: string; readonly risk: string }[];
}

export interface RoastReport {
  readonly verdict: string;
  readonly areas: readonly { readonly key: string; readonly label: string; readonly count: number; readonly worst: VibeSeverity; readonly line: string; readonly refs: readonly { readonly file: string; readonly line: number; readonly message: string }[] }[];
}

export interface VibeIgnore { readonly path: string; readonly rule?: string }
export type VibeExport = 'sarif' | 'markdown' | 'json';

export interface VibecheckBridge {
  last(root: string): Promise<VibeResult | null>;
  /** `changed` rereads what git reports as changed and merges it into the last full check. */
  check(root: string, options?: { readonly scope?: 'full' | 'changed'; readonly registryLookups?: boolean }): Promise<VibeResult>;
  ignore(root: string, entry: VibeIgnore): Promise<VibeResult>;
  /** Saves where the user chooses; null when they cancel. */
  export(root: string, format: VibeExport): Promise<string | null>;
  /** Turns rechecking on save on or off; without `on`, says whether it is on. */
  watch(root: string, on?: boolean): Promise<boolean>;
  reality(root: string): Promise<RealityReport>;
  structure(root: string): Promise<StructureReport>;
  roast(root: string): Promise<RoastReport>;
  /** A check finished somewhere else: an agent turn, or watching. */
  onResult(listener: (result: VibeResult) => void): () => void;
}

/* ---------------- Readings ---------------- */

export interface VibeLane { readonly id: string; readonly label: string; readonly blurb: string; readonly engines: readonly string[] }
/** The VS Code extension's scan presets, as views over one check. Every engine belongs to exactly one. */
export const LANES: readonly VibeLane[] = [
  { id: 'secrets', label: 'Secrets', blurb: 'Leaked keys, credentialed URLs, env files git tracks', engines: ['credentials', 'config-hygiene'] },
  { id: 'hallucinations', label: 'Hallucinations', blurb: 'Packages that do not exist, look-alikes, fake features', engines: ['phantom-dep', 'slopsquat', 'import-boundary', 'fake-features'] },
  { id: 'security', label: 'Security', blurb: 'Injection, unsafe eval, weak crypto, risky agent rules', engines: ['security', 'security-pattern', 'ai-rules-attack'] },
  { id: 'ghost', label: 'Ghost routes', blurb: 'Calls and routes that lead nowhere', engines: ['ghost-route'] },
  { id: 'incomplete', label: 'Unfinished code', blurb: 'Stubs, TODO bodies, half-written functions', engines: ['incomplete-impl'] },
  { id: 'logic', label: 'Logic', blurb: 'Swallowed errors and logic gaps', engines: ['error-handling', 'logic-gap'] },
  { id: 'performance', label: 'Performance', blurb: 'Patterns that slow down as the app grows', engines: ['perf-antipattern'] },
  { id: 'types', label: 'Types', blurb: 'Type contracts the code breaks', engines: ['type-contract'] },
];

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export const findingTotal = (r: Pick<VibeResult, 'bySeverity'>): number => SEVERITIES.reduce((n, s) => n + r.bySeverity[s], 0);
/** Groups in first-seen order; findings arrive worst first, so the worst group leads. */
export function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}
export const worstOf = (findings: readonly { readonly severity: VibeSeverity }[]): VibeSeverity | null =>
  SEVERITIES.find((s) => findings.some((f) => f.severity === s)) ?? null;

export function laneReading(result: VibeResult, lane: VibeLane): { readonly total: number; readonly worst: VibeSeverity | null } {
  return {
    total: lane.engines.reduce((n, e) => n + (result.byEngine[e] ?? 0), 0),
    worst: worstOf(result.findings.filter((f) => lane.engines.includes(f.engine))),
  };
}

const WEIGHT: Readonly<Record<VibeSeverity, number>> = { critical: 8, high: 4, medium: 2, low: 1, info: 0.5 };
/** Files carrying the most, and the worst, findings. */
export function hottestFiles(findings: readonly VibeFinding[], limit = 8): { file: string; count: number; weight: number; worst: VibeSeverity }[] {
  const byFile = groupBy(findings, (f) => f.file);
  return [...byFile]
    .map(([file, list]) => ({ file, count: list.length, weight: list.reduce((n, f) => n + WEIGHT[f.severity], 0), worst: worstOf(list)! }))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file))
    .slice(0, limit);
}

/** One line per distinct suggestion, worst and most frequent first. */
export function fixFirst(findings: readonly VibeFinding[], limit = 5): { suggestion: string; severity: VibeSeverity; findings: VibeFinding[] }[] {
  const bySuggestion = groupBy(findings.filter((f) => f.suggestion), (f) => f.suggestion!);
  return [...bySuggestion]
    .map(([suggestion, list]) => ({ suggestion, severity: worstOf(list)!, findings: list }))
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || b.findings.length - a.findings.length)
    .slice(0, limit);
}

export interface DoctorLine { readonly id: string; readonly label: string; readonly status: 'pass' | 'warn' | 'fail'; readonly detail: string; readonly lane?: string }
/** One honest line for each thing worth knowing about this check. */
export function doctor(r: VibeResult): DoctorLine[] {
  const count = (pick: (f: VibeFinding) => boolean) => r.findings.filter(pick).length;
  const repoLevel = r.failures.filter((f) => !f.file);
  const brokenFiles = new Set(r.failures.flatMap((f) => f.file ?? [])).size;
  const env = count((f) => f.rule === 'HYG001');
  const keys = count((f) => f.engine === 'credentials');
  const mcp = count((f) => f.rule === 'HYG002' || f.rule === 'HYG003' || f.rule === 'HYG004');
  const rules = count((f) => f.engine === 'ai-rules-attack');
  // When config checks could not run, "none found" would be a guess.
  const hygieneRan = !repoLevel.some((f) => f.engine === 'config-hygiene') && r.engines.includes('config-hygiene');
  const line = (id: string, label: string, bad: number, badText: string, goodText: string, lane: string, known = true): DoctorLine =>
    bad ? { id, label, status: 'fail', detail: badText, lane } : known ? { id, label, status: 'pass', detail: goodText } : { id, label, status: 'warn', detail: 'Not checked, so unknown.' };
  return [
    repoLevel.length
      ? { id: 'engines', label: 'Every engine ran', status: 'fail', detail: repoLevel.map((f) => `${f.engine}: ${f.message}.`).join(' ') }
      : brokenFiles || r.skipped
        ? { id: 'engines', label: 'Every engine ran', status: 'warn', detail: [brokenFiles && `${plural(brokenFiles, 'file')} hit an engine error`, r.skipped && `${plural(r.skipped, 'file')} too large to read`].filter(Boolean).join('; ') + '. Those are unknown, not clean.' }
        : { id: 'engines', label: 'Every engine ran', status: 'pass', detail: `${r.engines.length} engines read ${plural(r.files, 'file')}.` },
    line('env', 'Env files git tracks', env, `${plural(env, 'tracked env file')} with a real secret. Rotate the secret, then untrack the file.`, 'No tracked env file carries a secret.', 'secrets', hygieneRan),
    line('keys', 'Keys in the code', keys, `Found ${plural(keys, 'likely credential')}.`, 'No hardcoded credentials found.', 'secrets'),
    line('mcp', 'MCP servers', mcp, `Found ${plural(mcp, 'problem')}: a server unpinned, off the allowlist or launched through a shell.`, 'Every configured server is allowlisted and pinned, or there are none.', 'secrets', hygieneRan),
    line('rules', 'Agent rules files', rules, `Found ${plural(rules, 'line')} written to steer an agent against you.`, 'No rules file tries to turn an agent against you.', 'security'),
  ];
}

/** Findings one prompt hands to the agent; the rest wait for the next. */
export const FIX_BATCH = 15;
/** Engines whose evidence stays out of prompts: it is a secret, or text written to steer an agent. The agent reads the line itself. */
const UNQUOTED = new Set(['credentials', 'config-hygiene', 'ai-rules-attack']);
/** What goes in the composer: where, what and the suggested fix, for one finding or a list. */
export function fixPrompt(findings: readonly VibeFinding[], project: string): string {
  const batch = findings.slice(0, FIX_BATCH);
  const lines = batch.map((f) => {
    const evidence = f.evidence && !UNQUOTED.has(f.engine) ? `\n  Code: ${JSON.stringify(f.evidence.trim().slice(0, 200))}` : '';
    return `- ${f.file}:${f.line} (${f.rule ?? f.engine}, ${f.severity})\n  Problem: ${f.message}${evidence}${f.suggestion ? `\n  Suggested fix: ${f.suggestion}` : ''}`;
  });
  return [
    `Fix ${batch.length === 1 ? 'this Code Check finding' : `these ${batch.length} Code Check findings`} in ${project}.`,
    '',
    ...lines,
    '',
    'Read each one in context first. If a finding is wrong, say why and leave that code alone. Otherwise make the smallest change that fixes it, keep other behaviour the same, and say what you changed.',
  ].join('\n');
}
export const realityPrompt = (findings: readonly RealityFinding[], project: string): string =>
  [
    `These imports in ${project} point at nothing real. Fix ${findings.length === 1 ? 'it' : 'them'}.`,
    '',
    ...findings.slice(0, FIX_BATCH).map((f) => `- ${f.file}:${f.line}: ${f.name ? `\`${f.name}\` from ` : ''}\`${f.specifier}\`\n  ${f.why}\n  ${f.fix}`),
    '',
    'Check what the code actually needs before installing anything. Never install a package only because its name appears here.',
  ].join('\n');
