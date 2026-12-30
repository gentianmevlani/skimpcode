/* What the user lets agent turns do without asking again, and the record of every decision.
 *
 * islx_approve (packages/islx-mcp) brings Claude Code's permission prompts into the app. Asking for every `pnpm test`
 * wears thin, so the user can widen one approval to a rule: "Bash commands starting `pnpm test`" or "WebFetch",
 * until the app quits. Rules never cover chained or substituted commands, and risky commands never get a rule.
 * Every decision is appended to a JSONL log the user can read. */
import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AgentId } from '../shared/agent-rules.mjs';
import { redact } from './night-shift-ideas.js';

export interface ApprovalRule {
  readonly tool: string;
  /** For Bash: the command must equal this or start with it plus a space. Absent: any use of the tool. */
  readonly prefix?: string;
  /** The rule that asked (shared/agent-rules.mjs), so that a yes to one kind of step never covers another. */
  readonly action?: string;
}

export interface ApprovalRecord {
  readonly at: string;
  readonly tool: string;
  readonly summary: string;
  readonly decision: 'allowed' | 'denied';
  /** The user answered, a rule they set decided, or nobody answered in time. */
  readonly by: 'user' | 'rule' | 'timeout';
  readonly rule?: ApprovalRule;
  readonly agent?: AgentId;
  readonly action?: string;
  /** The project's folder. */
  readonly project?: string;
}

/** Shell syntax that runs more than one thing: a rule for the first command must not cover the rest. */
const CHAINED = /[;&|`\n]|\$\(|>\s*\S|<\(/;
/** Commands too risky to allow wholesale. Each one is asked every time. */
const RISKY = /^(sudo|rm|rmdir|mv|dd|chmod|chown|mkfs|kill|killall|pkill|shutdown|reboot|curl|wget|ssh|scp|eval|exec|sh|bash|zsh|env)\b|^git\s+(push|reset|clean|checkout|rebase|branch\s+-D)\b|^(npm|pnpm|yarn)\s+publish\b/;

const commandOf = (input: Record<string, unknown>): string => (typeof input.command === 'string' ? input.command.trim() : '');

/** One line saying what the tool call would do, for the dialog and the log. */
export function approvalSummary(tool: string, input: Record<string, unknown>): string {
  const pick = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '');
  const what = commandOf(input) || pick('url') || pick('file_path') || pick('path') || pick('pattern') || JSON.stringify(input);
  return `${tool}: ${what}`.slice(0, 500);
}

/**
 * The rule the user could widen this request to, or null when none is safe. Bash: the command's first two words
 * ("pnpm test", "npx vitest"), or just the first when the second is a flag or path. Other tools: the tool itself.
 */
export function suggestRule(tool: string, input: Record<string, unknown>): ApprovalRule | null {
  if (tool !== 'Bash') return /^[A-Za-z][\w.-]*$/.test(tool) ? { tool } : null;
  const cmd = commandOf(input);
  if (!cmd || CHAINED.test(cmd) || RISKY.test(cmd)) return null;
  const words = cmd.split(/\s+/);
  const first = words[0]!;
  if (/[=/\\]/.test(first)) return null; // VAR=x cmd, ./script, /abs/path: too specific or too broad to name safely
  const second = words[1];
  const prefix = second && !second.startsWith('-') && !/[/\\.]/.test(second) ? `${first} ${second}` : first;
  return { tool, prefix };
}

/** Whether a rule covers this request. Chained Bash commands are never covered, whatever the rule says. */
export function ruleCovers(rule: ApprovalRule, tool: string, input: Record<string, unknown>): boolean {
  if (rule.tool !== tool) return false;
  if (rule.prefix === undefined) return tool !== 'Bash';
  const cmd = commandOf(input);
  if (!cmd || CHAINED.test(cmd) || RISKY.test(cmd)) return false;
  return cmd === rule.prefix || cmd.startsWith(`${rule.prefix} `);
}

export function describeRule(rule: ApprovalRule): string {
  return rule.prefix !== undefined ? `${rule.tool} commands starting “${rule.prefix}”` : `any ${rule.tool}`;
}

const MAX_LOG = 5 * 1024 * 1024;

/** The rules for this run of the app, and the log of decisions. */
export class AgentApprovals {
  private readonly rules: ApprovalRule[] = [];

  constructor(private readonly logPath: string | null) {}

  covering(tool: string, input: Record<string, unknown>, action?: string): ApprovalRule | null {
    return this.rules.find((r) => (r.action === undefined || r.action === action) && ruleCovers(r, tool, input)) ?? null;
  }

  allow(rule: ApprovalRule): void {
    if (!this.rules.some((r) => r.tool === rule.tool && r.prefix === rule.prefix && r.action === rule.action)) this.rules.push(rule);
  }

  list(): readonly ApprovalRule[] {
    return [...this.rules];
  }

  async record(entry: Omit<ApprovalRecord, 'at'>): Promise<void> {
    if (!this.logPath) return;
    const line = `${JSON.stringify({ at: new Date().toISOString(), ...entry, summary: redact(entry.summary) })}\n`;
    try {
      await mkdir(dirname(this.logPath), { recursive: true });
      const size = await stat(this.logPath).then((s) => s.size, () => 0);
      if (size > MAX_LOG) await rename(this.logPath, this.logPath.replace(/\.jsonl$/, '.1.jsonl'));
      await appendFile(this.logPath, line, 'utf8');
    } catch {
      // The decision stands; a log that can't be written never blocks the agent or the user.
    }
  }
}
