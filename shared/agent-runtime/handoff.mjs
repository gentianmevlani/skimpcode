/**
 * Shared continuation brief builder for mid-turn usage-limit and provider handoffs
 * across the desktop workspace, Agent SKIM1.0, and the terminal CLI (`--carry-on`).
 */

const HANDOFF_LABELS = Object.freeze({
  skimmer: 'Agent SKIM1.0',
  'bloody-skimmer': 'Bloody SKIM1.0',
  'claude-code': 'Claude Code',
  claude: 'Claude Code',
  codex: 'Codex',
  'gemini-cli': 'Antigravity',
  gemini: 'Antigravity',
  agy: 'Antigravity',
  google: 'Gemini API',
  openrouter: 'OpenRouter',
  cerebras: 'Cerebras',
  grok: 'Grok',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  llamacpp: 'llama.cpp',
  mlx: 'MLX',
  gpt4all: 'GPT4All',
  'skimpcode-cloud': 'SkimpCode Cloud',
});

export function handoffProviderLabel(id) {
  return HANDOFF_LABELS[id] || String(id ?? 'The agent');
}

const FILE_EDIT_TOOL_RE =
  /^(?:Edit|Write|MultiEdit|NotebookEdit|edit_file|multi_edit|write_file|apply_patch|file_change|replace_file_content|multi_replace_file_content|write_to_file)$/i;

const cleanLine = (s, max = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Builds the structured continuation brief passed to an incoming agent when a prior agent
 * ran out of usage or stopped mid-turn. Preserves unfinished prompts, checklist todos,
 * executed steps, changed files (from git diff or edit-tool fallback), and partial findings.
 */
export function buildHandoffNote(stopped, files = [], labelOf = handoffProviderLabel, reasonPhrase = 'ran out of usage') {
  if (!Array.isArray(stopped) || !stopped.length) return '';
  const prompt = stopped.at(-1)?.prompt ?? '';
  const earlier = [...new Set(stopped.map((t) => t.prompt).filter(Boolean))].filter((p) => p !== prompt);
  const allTools = stopped.flatMap((t) => t.toolCalls ?? []);
  const steps = allTools
    .filter((s) => (!s.source || s.source === 'provider') && s.ok !== false && !['Model', 'Account', 'Thought', 'Guidance'].includes(s.name ?? ''))
    .map((s) => cleanLine(`${s.name ?? 'tool'} ${s.target ?? ''}`));
  const recent = [...new Set([...steps].reverse())].slice(0, 24).reverse();

  // Merge git-detected files with turn.modifiedFiles and targets of successful file-editing tools
  const mergedFiles = new Set((files ?? []).filter((f) => typeof f === 'string' && f.trim()));
  for (const t of stopped) {
    for (const f of t.modifiedFiles ?? []) {
      if (typeof f === 'string' && f.trim()) mergedFiles.add(f.trim());
    }
    for (const s of t.toolCalls ?? []) {
      if ((!s.source || s.source === 'provider') && s.ok !== false && FILE_EDIT_TOOL_RE.test(s.name ?? '') && typeof s.target === 'string') {
        const candidate = s.target.trim();
        if (candidate && !candidate.includes(' ') && candidate.length <= 200) mergedFiles.add(candidate);
      }
    }
  }
  const fileList = [...mergedFiles];

  // Extract latest checklist / todo list if the stopped agent tracked one
  let latestTodos = null;
  for (let i = allTools.length - 1; i >= 0; i--) {
    const todos = allTools[i]?.todos ?? allTools[i]?.input?.todos;
    if (Array.isArray(todos) && todos.length > 0) {
      latestTodos = todos;
      break;
    }
  }

  // Extract partial assistant notes streamed before the limit hit (excluding pure error echo)
  const notes = [];
  for (const t of stopped) {
    const raw = String(t.partialText || t.assistantText || '').trim();
    if (!raw || raw === String(t.error || '').trim()) continue;
    notes.push(cleanLine(raw, 600));
  }
  const recentNotes = [...new Set(notes)].slice(-2);

  const who = [...new Set(stopped.map((t) => labelOf(t.providerId)))].join(' and then ');
  return [
    `${who} ${reasonPhrase} while working on this request. Continue from where that work stopped. Do not start over, and do not repeat a step that is done: check the files as they are now first.`,
    ...(earlier.length ? ['Also asked just before, and not finished:', ...earlier.slice(-4).map((p) => `- ${cleanLine(p, 1500)}`)] : []),
    ...(latestTodos
      ? [
          'Checklist progress so far:',
          ...latestTodos.slice(0, 20).map((td) => `- [${cleanLine(td.status || (td.completed ? 'completed' : 'pending'), 24)}] ${cleanLine(td.text || td.content || '', 240)}`),
        ]
      : []),
    ...(recent.length ? ['Recent steps already run:', ...recent.map((s) => '- ' + s)] : []),
    ...(fileList.length ? ['Files already changed:', ...fileList.slice(0, 40).map((f) => `- ${cleanLine(f)}`)] : []),
    ...(recentNotes.length ? ['Notes before stopping:', ...recentNotes.map((n) => `- ${n}`)] : []),
  ].join('\n');
}
