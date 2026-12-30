import { canStageAbility } from './engine.js';

/**
 * The composer's ExoSkills and Abilities menus, read from the engine's `capabilities` reply (the same
 * one the Abilities area reads). Picks travel as the commands workspace routing already understands
 * (electron/workspace-routing.ts): a skill as an `/exo <name>` prefix on the request, an ability as
 * the whole message `/ability <name>`, which runs locally with no model call.
 */
export interface ComposerMenuItem { readonly name: string; readonly description: string }
export interface ComposerAbility extends ComposerMenuItem {
  readonly id: string;
  readonly artifactSha256: string;
  readonly version: string;
  readonly effect: 'Read-only' | 'Stages changes';
  readonly inputs: readonly string[];
}
export interface ComposerMenus { readonly skills: readonly ComposerMenuItem[]; readonly abilities: readonly ComposerAbility[] }

const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/; // what routing accepts after `/exo`
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object') : [];
const text = (value: unknown): string => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';

export function installedAbilities(records: unknown): ComposerAbility[] {
  return rows(records).flatMap(r => {
    if (r.stage !== 'graduated' || r.invalid || (r.risk !== 'readOnly' && !canStageAbility(r))) return [];
    const id = text(r.id), name = text(r.title), artifactSha256 = text(r.artifactSha256);
    if (!name || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(id) || !/^[a-f0-9]{64}$/.test(artifactSha256)) return [];
    const inputs = rows(r.parameters).map(p =>
      `${text(p.name)} (${text(p.type)}, ${p.defaultValue === undefined ? 'required' : 'optional'}) ${text(p.description).slice(0, 160)}`.trimEnd());
    return [{ id, name, description: text(r.summary), artifactSha256, version: text(r.version),
      effect: r.risk === 'readOnly' ? 'Read-only' : 'Stages changes', inputs }];
  });
}

/** Every keyword must occur in the catalog entry. Results never trigger execution. */
export function searchAbilities(abilities: readonly ComposerAbility[], query: string): ComposerAbility[] {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
  const terms = normalize(query).match(/[\p{L}\p{N}]+/gu) ?? [];
  if (query.trim() && !terms.length) return [];
  return abilities.filter(a => {
    const fields = normalize([a.id, a.name, a.description, a.version, a.effect, ...a.inputs].join(' '));
    return terms.every(term => fields.includes(term));
  }).sort((a, b) => a.name.localeCompare(b.name) || b.version.localeCompare(a.version, undefined, { numeric: true })
    || a.artifactSha256.localeCompare(b.artifactSha256));
}

export function composerMenus(payload: unknown): ComposerMenus {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const skills = rows(p.exo)
    .filter((c) => c.origin === 'exoSkill' && text(c.id).startsWith('skill:'))
    .map((c) => ({ name: text(c.id).slice('skill:'.length), description: text(c.summary) }))
    .filter((s) => SKILL_ID.test(s.name));
  // Only abilities `/ability` can run straight away: graduated and intact. The rest wait in Abilities for review.
  return { skills, abilities: installedAbilities(p.forgedRecords) };
}

export const withSkill = (request: string, skill: string | null): string => (skill ? `/exo ${skill} ${request}` : request);
export const abilityCommand = (name: string, params: Record<string, unknown> = {}, artifactSha256?: string): string =>
  `/ability ${name}${artifactSha256 ? '@' + artifactSha256 : ''}${Object.keys(params).length ? ' ' + JSON.stringify(params) : ''}`;

/** Matches explicit local commands even while their input object is incomplete. */
export const abilityPrefix = /^\s*(?:\[Execution Mode:[^\]\r\n]+\]\s*)?(?:\/(?:ability|forge)|(?:please\s+)?(?:run|use)\s+(?:the\s+)?ability)(?=\s|$)\s*/i;
