/*
 * Shell command → scannable risk tokens for the approval card. Display only: the host (flow-authority.mjs) decides
 * what runs and what a session grant covers. Fails closed: anything unrecognised is at least "caution".
 */
export type RiskTier = 'safe' | 'caution' | 'critical';
export type ShellOp = '&&' | '||' | ';' | '|';

export interface ShellSegment {
  readonly text: string;
  readonly op?: ShellOp;
  readonly binary: string;
  readonly args: readonly string[];
  readonly risk: RiskTier;
  readonly reasons: readonly string[];
}

export interface ShellRisk {
  readonly risk: RiskTier;
  readonly segments: readonly ShellSegment[];
}

const RANK: Record<RiskTier, number> = { safe: 0, caution: 1, critical: 2 };
const READ_ONLY = new Set(['ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'rg', 'grep', 'find', 'echo', 'which', 'tsc', 'vitest', 'pytest', 'jest']);
const SAFE_SUB: Record<string, ReadonlySet<string>> = {
  git: new Set(['status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'ls-files']),
  pnpm: new Set(['test', 'lint', 'typecheck', 'build', 'check']),
  npm: new Set(['test']),
  yarn: new Set(['test', 'lint']),
  cargo: new Set(['check', 'test', 'clippy', 'build']),
  go: new Set(['test', 'vet', 'build']),
  node: new Set(['--test']),
};

const CRITICAL: readonly [RegExp, string][] = [
  [/\$\(|`/, 'Runs a substituted subcommand'],
  [/\b(eval|sudo|su|doas|mkfs|dd|shutdown|reboot)\b/, 'Privileged or raw execution'],
  [/\b(sh|bash|zsh|python3?|node)\s+-[ce]\b/, 'Runs an inline script string'],
  [/\brm\b.*\s-[a-zA-Z]*[rf]|\brm\b.*--(recursive|force)/, 'Recursive or forced delete'],
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-zA-Z]*f|push\b.*(--force|-f\b)|checkout\s+--\s)/, 'Discards work or rewrites history'],
  [/\b(chmod|chown)\b/, 'Changes permissions or ownership'],
  [/(^|[\s/])(\.env(\.\w+)?|id_rsa|id_ed25519|credentials\.json)(\s|$)/, 'Touches a secrets file'],
];
const CAUTION: readonly [RegExp, string][] = [
  [/\b(curl|wget|nc|ssh|scp|rsync)\b/, 'Uses the network'],
  [/\b(pnpm|npm|yarn|bun|pip3?|cargo|uv)\s+(add|install|i|remove|uninstall|publish)\b/, 'Changes dependencies (may run install scripts)'],
  [/\b(mv|cp|mkdir|touch|rm|ln)\b/, 'Changes files'],
  [/\bgit\s+(commit|push|merge|rebase|stash|tag|branch\s+-[dD])\b/, 'Changes git state'],
  [/>>?/, 'Writes output to a file'],
];

/** Split on && || ; | outside quotes. */
export function splitShellChain(cmd: string): { op?: ShellOp; text: string }[] {
  const out: { op?: ShellOp; text: string }[] = [];
  let buf = '';
  let quote: string | null = null;
  let op: ShellOp | undefined;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    if ((ch === "'" || ch === '"') && cmd[i - 1] !== '\\') quote = quote === ch ? null : (quote ?? ch);
    else if (!quote) {
      const two = ch + (cmd[i + 1] ?? '');
      const hit: ShellOp | null = two === '&&' || two === '||' ? two : ch === ';' || ch === '|' ? ch : null;
      if (hit) {
        if (buf.trim()) out.push({ op, text: buf.trim() });
        op = hit;
        buf = '';
        i += hit.length - 1;
        continue;
      }
    }
    buf += ch;
  }
  if (buf.trim()) out.push({ op, text: buf.trim() });
  return out;
}

export function parseShellRisk(command: string): ShellRisk {
  let risk: RiskTier = 'safe';
  const segments = splitShellChain(command.trim()).map(({ op, text }): ShellSegment => {
    const words = text.split(/\s+/).filter(Boolean);
    let b = 0;
    while (b < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[b]!)) b++; // FOO=1 cmd
    const binary = words[b] ?? '';
    const args = words.slice(b + 1);
    const reasons: string[] = [];
    let r: RiskTier = 'caution';
    if (binary === 'cd') {
      const dir = args[0] ?? '~';
      if (/^[/~]|\.\./.test(dir)) { r = 'critical'; reasons.push(`Leaves the project (${dir})`); } else r = 'safe';
    } else if (READ_ONLY.has(binary) || SAFE_SUB[binary]?.has(args[0] ?? '')) r = 'safe';
    if (op === '|' && /^(sh|bash|zsh|python3?|node)$/.test(binary)) { r = 'critical'; reasons.push(`Pipes input into ${binary}`); }
    for (const [re, why] of CAUTION) if (re.test(text)) { if (r === 'safe') r = 'caution'; reasons.push(why); }
    for (const [re, why] of CRITICAL) if (re.test(text)) { r = 'critical'; reasons.push(why); }
    if (r === 'caution' && !reasons.length) reasons.push(`Not a known read-only command: ${binary || '(empty)'}`);
    if (RANK[r] > RANK[risk]) risk = r;
    return { text, op, binary, args, risk: r, reasons };
  });
  return { risk, segments };
}

/** Label for the host's session grant (mirrors shellAllowPrefix in flow-authority.mjs; the host is the authority). */
export function allowPrefixLabel(command: string): string | null {
  const w = command.trim().split(/\s+/);
  if (!w[1]) return null;
  return w[1] === 'run' || w[1] === 'exec' ? (w[2] ? w.slice(0, 3).join(' ') : null) : w.slice(0, 2).join(' ');
}
