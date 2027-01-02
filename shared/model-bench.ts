/** The language-model benchmarks SkimpCode shows, read from the `benchmarks` OpenRouter lists with each model. The app and the browser preview share this reader. */

/** Artificial Analysis indexes, 0 to 100, higher is better. `about` says what each one tests, after their methodology pages. */
export const INDEXES = [
  { id: 'intelligence', label: 'Intelligence', about: 'Nine tests of knowledge work, coding, science and general knowledge, in one score.' },
  { id: 'coding_agent', label: 'Coding agent', about: 'Finishing real software jobs in a repository and a terminal, and explaining how the code works.' },
  { id: 'engineering', label: 'Engineering', about: 'Engineering knowledge, science, reasoning and coding.' },
  { id: 'finance_and_accounting', label: 'Finance', about: 'Finance and accounting work, mostly done as an agent.' },
  { id: 'strategy_and_ops', label: 'Operations', about: 'Operations, HR, marketing, sales and support work.' },
  { id: 'legal', label: 'Legal', about: 'Legal knowledge, casework and long documents.' },
  { id: 'healthcare_and_medical', label: 'Health', about: 'Clinical knowledge, pharmacy work and reading patient records.' },
  { id: 'economics', label: 'Economics', about: 'Economics knowledge, analysis and reasoning with numbers.' },
  { id: 'cyber', label: 'Security', about: 'Finding and fixing vulnerabilities in real repositories.' },
  { id: 'multilingual', label: 'Languages', about: 'The same knowledge test in 16 languages.' },
  { id: 'openness', label: 'Openness', about: 'How much is published: the weights, the license, the training data and the method.' },
] as const;
export type IndexId = (typeof INDEXES)[number]['id'];

/** Design Arena boards, where people pick the better of two results without seeing who made them. `agents/…` models worked step by step with tools. */
export const ARENAS = [
  { id: 'models/codecategories', label: 'All code' },
  { id: 'models/website', label: 'Websites' },
  { id: 'models/uicomponent', label: 'UI parts' },
  { id: 'models/gamedev', label: 'Games' },
  { id: 'models/3d', label: '3D scenes' },
  { id: 'models/dataviz', label: 'Charts' },
  { id: 'models/svg', label: 'SVG drawings' },
  { id: 'agents/fullstack', label: 'Full-stack apps' },
  { id: 'agents/webapps', label: 'Web apps' },
  { id: 'agents/mobileapps', label: 'Mobile apps' },
  { id: 'agents/androidnative', label: 'Android apps' },
  { id: 'agents/godotgamedev', label: 'Godot games' },
  { id: 'agents/blender3d', label: 'Blender scenes' },
  { id: 'agents/codetovideo', label: 'Video from code' },
  { id: 'agents/python-pptxslides', label: 'Slides' },
  { id: 'agents/spreadsheet', label: 'Spreadsheets' },
  { id: 'agents/pdf', label: 'PDFs' },
] as const;
export type ArenaId = (typeof ARENAS)[number]['id'];

export interface ArenaScore { readonly elo: number; /** Share of its matches it won, 0 to 100. */ readonly win: number | null }
export interface ModelBench {
  readonly intelligence: number | null;
  readonly codeElo: number | null;
  /** Finance, operations, legal, health, engineering, economics, in that order. */
  readonly domains: readonly (number | null)[];
  readonly scores?: Readonly<Partial<Record<IndexId, number>>>;
  readonly arena?: Readonly<Partial<Record<ArenaId, ArenaScore>>>;
}

const DOMAINS = ['finance_and_accounting', 'strategy_and_ops', 'legal', 'healthcare_and_medical', 'engineering', 'economics'] as const;
const num = (raw: unknown, max: number): number | null => {
  const n = Number(raw);
  return raw != null && Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};

/** OpenRouter also has slots for coding, agentic and decision scores, but fills them for next to no model (checked 2027-01-02). */
export function benchOf(raw: unknown): ModelBench | null {
  const b = raw as { artificial_analysis?: Record<string, unknown> | null; design_arena?: unknown } | null | undefined;
  const scores: Partial<Record<IndexId, number>> = {}, arena: Partial<Record<ArenaId, ArenaScore>> = {};
  for (const { id } of INDEXES) { const v = num(b?.artificial_analysis?.[`${id}_index`], 100); if (v !== null) scores[id] = v; }
  const entries = Array.isArray(b?.design_arena) ? (b.design_arena as Record<string, unknown>[]) : [];
  for (const { id } of ARENAS) {
    const e = entries.find((x) => `${x?.arena}/${x?.category}` === id), elo = num(e?.elo, 4000);
    if (elo !== null) arena[id] = { elo, win: num(e?.win_rate, 100) };
  }
  if (!Object.keys(scores).length && !Object.keys(arena).length) return null;
  return { intelligence: scores.intelligence ?? null, codeElo: arena['models/codecategories']?.elo ?? null, domains: DOMAINS.map((d) => scores[d] ?? null), scores, arena };
}
