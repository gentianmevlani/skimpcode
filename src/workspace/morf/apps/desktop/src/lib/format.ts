// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
import type { LedgerView, ToolCallView, Verdict } from '../../shared/hub-api';

const AGENT_LABELS: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
};

export function agentLabel(agent: string): string {
  return AGENT_LABELS[agent] ?? agent;
}

export const VERDICT_LABEL: Readonly<Record<Verdict, string>> = {
  allow: 'Allowed',
  ask: 'Asks',
  deny: 'Blocked',
};

export const INTEGRITY_LABEL: Readonly<Record<LedgerView['integrityMode'], string>> = {
  'hmac-sha256': 'HMAC-SHA256',
  'sha256-chain': 'SHA-256 hash chain',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Epoch ms for an ISO string, or NaN. */
export function parseTime(iso: string | undefined | null): number {
  if (!iso) return Number.NaN;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : Number.NaN;
}

/** HH:MM:SS in local time. */
export function formatClock(iso: string | undefined): string {
  const t = parseTime(iso);
  if (Number.isNaN(t)) return '--:--:--';
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** "14:02:11" when today, otherwise "Oct 3 14:02:11". */
export function formatStamp(iso: string | undefined, now: number = Date.now()): string {
  const t = parseTime(iso);
  if (Number.isNaN(t)) return '—';
  const d = new Date(t);
  const today = new Date(now);
  const sameDay =
    d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  const clock = formatClock(iso);
  return sameDay ? clock : `${MONTHS[d.getMonth()]} ${d.getDate()} ${clock}`;
}

/** Countdown text: "42s", "12m 05s", "1h 02m". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${pad2(m)}m`;
  if (m > 0) return `${m}m ${pad2(s)}s`;
  return `${s}s`;
}

/** "in 24m", "6m ago", "just now". */
export function formatRelative(iso: string | undefined, now: number): string {
  const t = parseTime(iso);
  if (Number.isNaN(t)) return '';
  const diff = t - now;
  const abs = Math.abs(diff);
  if (abs < 45_000) return diff >= 0 ? 'in under a minute' : 'just now';
  let text: string;
  if (abs < 3_600_000) text = `${Math.round(abs / 60_000)}m`;
  else if (abs < 86_400_000) text = `${Math.round(abs / 3_600_000)}h`;
  else text = `${Math.round(abs / 86_400_000)}d`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

/** Replace the home directory with "~" (macOS and Linux layouts). */
export function abbreviatePath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

export function shortHash(hash: string | null | undefined, length = 10): string {
  if (!hash) return '—';
  return hash.length > length ? hash.slice(0, length) : hash;
}

/** The command, path, or tool name an agent call carried. */
export function callText(call: ToolCallView | null | undefined): string {
  if (!call) return '';
  if (call.kind === 'shell') return call.command ?? '';
  if (call.kind === 'read' || call.kind === 'write') return call.path ?? '';
  return call.name ?? call.command ?? call.path ?? '';
}

export function callKindLabel(call: ToolCallView | null | undefined): string {
  if (!call) return '';
  switch (call.kind) {
    case 'shell':
      return 'Shell';
    case 'read':
      return 'Read';
    case 'write':
      return 'Write';
    default:
      return 'Tool';
  }
}

export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** A readable message for a rejected bridge call (strips Electron's IPC prefix). */
export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^(?:Type)?Error:\s*/, '')
    .trim();
  return cleaned || 'Something went wrong.';
}
