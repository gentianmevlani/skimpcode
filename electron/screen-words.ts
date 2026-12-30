/** "When words show up on screen" schedules: reads the screen with electron/native/screen-words.swift, on this Mac only. */
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface WatchRuleSpec {
  id: string;
  pattern: string;
  caseSensitive?: boolean;
  mode?: 'appeared' | 'disappeared' | 'always';
  cooldownSec?: number;
}

/** Says what matched when a look at the screen should fire the rule, else null. */
export function screenRule(rule: WatchRuleSpec, now: () => number = Date.now): (text: string) => string | null {
  const pattern = new RegExp(rule.pattern, rule.caseSensitive ? '' : 'i');
  const mode = rule.mode ?? 'appeared';
  let was = false;
  let last = -Infinity;
  return (text) => {
    const hit = pattern.exec(text);
    const fire = mode === 'always' ? hit !== null : mode === 'appeared' ? hit !== null && !was : hit === null && was;
    was = hit !== null;
    if (!fire || now() - last < (rule.cooldownSec ?? 1) * 1000) return null;
    last = now();
    return hit?.[0] ?? '';
  };
}

export async function watchScreenWords(helper: string, { displayId, rule, intervalMs, onTrigger, onBlocked }: {
  readonly displayId?: number;
  readonly rule: WatchRuleSpec;
  readonly intervalMs?: number;
  readonly onTrigger: (matchedText: string) => void;
  readonly onBlocked: (reason: string) => void;
}, start: typeof spawn = spawn): Promise<{ stop(): Promise<void> }> {
  const check = screenRule(rule);
  const child: ChildProcess = start(helper, [String(intervalMs ?? 2000), String(displayId ?? 0), String(process.pid)], { stdio: ['ignore', 'pipe', 'ignore'] });
  let over = false;
  const end = (why: string) => { if (!over) { over = true; onBlocked(why); } };
  child.once('error', (error) => end(error.message));
  child.once('exit', () => end('The screen reader stopped.'));
  createInterface({ input: child.stdout! }).on('line', (line) => {
    if (over) return;
    try {
      const look = JSON.parse(line) as { text?: string; blocked?: string };
      if (look.blocked) { end(look.blocked); return; }
      const matched = check(look.text ?? '');
      if (matched !== null) onTrigger(matched);
    } catch { /* half a line when the reader stops */ }
  });
  return { stop: async () => { over = true; child.kill(); } };
}
