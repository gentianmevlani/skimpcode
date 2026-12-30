import { parseCallerQuery } from '../packages/workspace-host/src/caller-query.mjs';
import { abilityPrefix } from './composer-menus.js';

export const DESKTOP_ABILITIES = [
  { id: 'secret-scan', title: 'Committed secret scan' },
  { id: 'lockfile-diff', title: 'Lockfile supply-chain diff' },
  { id: 'env-doctor', title: 'Worktree environment doctor' },
] as const;

export type DesktopAbilityId = typeof DESKTOP_ABILITIES[number]['id'];

export interface DesktopAbilitySpec {
  readonly id: DesktopAbilityId;
  readonly title: string;
}

const normalizeKey = (text: string): string => text.toLowerCase().replace(/[\p{P}\s]+/gu, ' ').trim();

export function findDesktopAbility(normalizedName: string): DesktopAbilitySpec | null {
  const target = normalizeKey(normalizedName);
  if (!target) return null;
  for (const spec of DESKTOP_ABILITIES) {
    if (normalizeKey(spec.id) === target || normalizeKey(spec.title) === target) {
      return spec;
    }
  }
  return null;
}

const EDIT = /\b(?:fix|remove|delete|rotate|replace|move|add|implement|write|create|update|upgrade|bump|install|refactor|change|rename|set ?up|configure|generate|make)\b/i;

/** Only short, read-only questions qualify for automatic checks. */
const SECRET = String.raw`(?:secrets?|api ?keys?|credentials?|access tokens?|passwords?)`;
const LEAK = String.raw`(?:exposed|leak(?:s|ed|ing)?|committed|checked in|hard-?coded)`;
const AUTO_CHECKS: readonly (readonly [DesktopAbilityId, RegExp])[] = [
  ['secret-scan', new RegExp(String.raw`\b${SECRET}\b[^?!\n]{0,40}\b(?:${LEAK}|in (?:the |this |my |our )?(?:repo(?:sitory)?|code(?:base)?|git))\b`
    + String.raw`|\b${LEAK}\b[^?!\n]{0,30}\b${SECRET}\b|\b(?:scan|check|search|audit)\b[^?!\n]{0,20}\bfor (?:any )?(?:leaked |exposed )?${SECRET}`, 'i')],
  ['env-doctor', /(?=.*(?:^|\s)(?:\.env\b|env(?:ironment)? (?:vars?|variables?|files?|keys?|config)\b))(?=.*\b(?:missing|check|doctor|wrong|broken|ok|okay|set|match|mismatch|compare|collid\w*|conflict\w*|duplicate\w*|empty)\b)/i],
  ['lockfile-diff', /(?=.*\b(?:lock ?files?|package-lock|pnpm-lock|yarn\.lock|dependenc(?:y|ies)|deps|supply[- ]chain|postinstall|install scripts?)\b)(?=.*\b(?:changed?|new|added|diff|risky|safe|suspicious|check|audit|review|scan)\b)/i],
];

export interface LocalCheckRequest {
  readonly id: DesktopAbilityId | 'ts-callers';
  readonly valid: boolean;
}

// Require a name boundary so longer commands and pinned catalog abilities keep their own routes.
const NAMES = DESKTOP_ABILITIES.flatMap(({ id, title }) => [id, title].map(name => ({
  id,
  pattern: new RegExp('^' + name.split(/[ -]/).join('(?:-|[ \\t]+)') + '(?=$|[\\s{\\[=(:])', 'i'),
})));
const ARGUMENT = /^(?:[{\[=(:-]|[\w.-]+\s*=)/;

/** Reserve malformed native invocations for local rejection before any provider sees them. */
export function localCheckRequest(request: string): LocalCheckRequest | null {
  const callers = parseCallerQuery(request);
  if (callers) return { id: 'ts-callers', valid: callers.valid };
  const text = request.trim().replace(/^\[Execution Mode:[^\]\r\n]+\]\s*/i, '');
  const ability = abilityPrefix.exec(text);
  const prefix = ability ?? /^(?:\/|(?:please\s+)?(?:run|use)\s+(?:the\s+)?)/i.exec(text);
  let command = text.slice(prefix?.[0].length ?? 0);
  if (ability) command = command.replace(/^run\s+/i, '');
  for (const { id, pattern } of NAMES) {
    const match = pattern.exec(command);
    if (!match) continue;
    const args = command.slice(match[0].length).trim();
    if (prefix || !args || match[0].toLowerCase() === id || ARGUMENT.test(args)) {
      return { id, valid: !args || /^\{\s*\}$/.test(args) };
    }
  }
  if (ability || /^(?:\/|@|swarm\s*:)/i.test(text) || text.length > 200 || /[\r\n]/.test(text) || EDIT.test(text)) return null;
  const id = AUTO_CHECKS.find(([, re]) => re.test(text))?.[0];
  return id ? { id, valid: true } : null;
}

export function localCheckId(text: string): LocalCheckRequest['id'] | null {
  return localCheckRequest(text)?.id ?? null;
}
