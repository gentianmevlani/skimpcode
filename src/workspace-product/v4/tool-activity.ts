import type { TurnStepTraceItem } from '../workspaceClient';

export type CheckKind = 'tests' | 'typecheck' | 'build' | 'lint';
export const COMMAND_TOOL = /^(bash|shell|shell_command|exec|exec_command|run|run_command|command|terminal)$/i;

export function splitLabel(label: string): { readonly name: string; readonly target: string } {
  const m = label.match(/^([^(\n]+?)\(([\s\S]*)\)$/);
  return { name: (m?.[1] ?? label).trim(), target: (m?.[2] ?? '').trim() };
}

export const CHECKS: readonly (readonly [CheckKind, RegExp])[] = [
  ['tests', /^(?:vitest|jest|mocha|pytest|python3? -m pytest|playwright test|go test|cargo test|node --test)(?: |$)/],
  ['typecheck', /^(?:tsc|vue-tsc|mypy|pyright|typecheck|type-check|check-types)(?: |$)/],
  ['build', /^(?:vite|cargo|go) build(?: |$)/],
  ['lint', /^(?:eslint|biome (?:check|lint)|ruff check|stylelint)(?: |$)/],
];

/** Recognize direct invocations only. Older hosts clipped targets at 120 characters without a marker. */
export function checkKind(target: string): CheckKind | undefined {
  if (target.length === 120 || /[\r\n;&|<>$`#()…\\]/.test(target)) return;
  const command = target.replace(/[ \t]+/g, ' ');
  if (/(?:^| )(?:--(?:help|version|list(?:Tests)?|collect-only|dry-run|show-config|showConfig|init|listFilesOnly)|-[hV])(?: |$|=)/.test(command)) return;
  const script = command.match(/^(?:npm|pnpm|yarn|bun) (?:run )?(test|lint|build)(?::[\w:.-]+)?(?: |$)/);
  if (script) return script[1] === 'test' ? 'tests' : script[1] === 'lint' ? 'lint' : 'build';
  const direct = command
    .replace(/^(?:npx(?: --no-install)?|bunx|npm exec(?: --)?|(?:npm|pnpm|yarn|bun)(?: exec| run)?) /, '')
    .replace(/^(?:\.\/)?node_modules\/\.bin\//, '');
  const kind = CHECKS.find(([, re]) => re.test(direct))?.[0];
  if (kind !== 'tests' && /(?:^| )-v(?: |$)/.test(direct)) return;
  return kind;
}

/** Presentation only. Keep the original label and output for inspection, receipts and approvals. */
const CHECK_ACTIONS: Record<CheckKind, string> = {
  tests: 'Running tests', typecheck: 'Checking types', lint: 'Running lint checks', build: 'Building project',
};

function commandAction(target: string): string {
  // Codex reports shell-wrapped commands. Classify the display label only.
  target = target.replace(/^\/bin\/(?:ba|z)?sh -lc ['"]/, '').replace(/['"]$/, '');
  const kind = checkKind(target);
  if (kind) return CHECK_ACTIONS[kind];
  if (/^(?:rg|grep|ag|find|fd|git grep)\b/.test(target)) return 'Searching files';
  if (/^(?:ls|tree|pwd)\b/.test(target)) return 'Exploring project';
  if (/^(?:cat|head|tail|less|wc)\b/.test(target)) return 'Reading files';
  if (/^git (?:status|diff|show)\b/.test(target)) return 'Checking changes';
  if (/^git log\b/.test(target)) return 'Reading commit history';
  if (/^(?:pnpm|npm|yarn|bun) (?:install|add|ci)\b/.test(target)) return 'Installing dependencies';
  return 'Running a command';
}

const AGENT_PHASES: Readonly<Record<string, string>> = {
  files: 'Located files (0 tokens)',
  contract: 'Compiled contract (0 tokens)',
  scout: 'Scouting repository',
  verify: 'Verifying edits',
  local: 'Resolving locally (0 tokens)',
  escalate: 'Escalating to deep reasoning',
  failover: 'Switching to backup lane',
  compact: 'Compacting context',
  continue: 'Continuing the job',
};

/** What to show for the engine's own steps, recorded as "Skimmer" or "Skimmer · Verify"; null for any other step. */
export function agentPhase(label: string): string | null {
  const m = /^skimmer\b(?:\s*·\s*(\w+))?/i.exec(label);
  return m ? (m[1] ? AGENT_PHASES[m[1].toLowerCase()] ?? 'Working' : 'Preparing route') : null;
}

const PAST: Readonly<Record<string, string>> = {
  Running: 'Ran', Checking: 'Checked', Reading: 'Read', Editing: 'Edited', Searching: 'Searched', Exploring: 'Explored', Installing: 'Installed',
  Building: 'Built', Looking: 'Looked', Inspecting: 'Inspected', Rolling: 'Rolled', Updating: 'Updated', Generating: 'Generated', Starting: 'Started',
  Testing: 'Tested', Preparing: 'Prepared', Browsing: 'Browsed', Using: 'Used', Verifying: 'Verified', Scouting: 'Scouted', Resolving: 'Resolved',
  Escalating: 'Escalated', Switching: 'Switched', Compacting: 'Compacted', Continuing: 'Continued',
};

/** A step in a few plain words, with its file or command: "Reading cart.ts", then "Read cart.ts". */
export function stepLine(step: TurnStepTraceItem, running: boolean): string {
  const { name, target } = splitLabel(step.label);
  let action = stepAction(step);
  if (target && !COMMAND_TOOL.test(name) && /^(?:Reading|Editing) files$/.test(action)) action = action.replace('files', target.split('/').pop()!);
  else if (action === 'Running a command' && target) {
    const line = target.replace(/^\/bin\/(?:ba|z)?sh -lc ['"]/, '').trim().split('\n')[0]!;
    action = `Running ${line.length > 60 ? `${line.slice(0, 59)}…` : line}`;
  }
  if (running) return action;
  const done = action.replace(/^\w+/, (verb) => PAST[verb] ?? verb);
  return step.ok === false ? `${done} · failed` : done;
}

export function stepAction(step: TurnStepTraceItem): string {
  if (step.kind === 'verification') return 'Verifying changes';
  if (step.kind !== 'tool') return 'Working';
  const { name, target } = splitLabel(step.label);
  if (name === 'islx_load_tools') return 'Preparing tools';
  if (name === 'islx_resolve') return 'Checking saved functions';
  if (name === 'islx_execute') return 'Running a verified function';
  if (name === 'islx_check') return 'Checking the work';
  if (name === 'islx_test_app') return 'Testing the app';
  const phase = agentPhase(name);
  if (phase) return phase;
  if (name === 'symbol_lookup') return 'Looking up symbol';
  if (name === 'git_inspect') return 'Inspecting git state';
  if (name === 'rollback_edits') return 'Rolling back edits';
  if (name === 'update_plan') return 'Updating plan';
  if (name === 'app_generate') return 'Generating the app';
  if (name === 'app_install') return 'Installing dependencies';
  if (name === 'app_preview') return 'Starting the preview';
  if (COMMAND_TOOL.test(name)) return commandAction(target);
  if (/^thought$/i.test(name)) return 'Thinking';
  if (/^(?:read|view|open|cat)/i.test(name)) return 'Reading files';
  if (/^(?:edit|write|multi_?edit|apply|patch|create)/i.test(name)) return 'Editing files';
  if (/^(?:web|fetch|browse|navigate)/i.test(name)) return 'Browsing the web';
  if (/^(?:grep|glob|search|find|ls|list)/i.test(name)) return 'Searching';
  return 'Using a tool';
}
