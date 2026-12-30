import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { abilityCommand, composerMenus, searchAbilities, withSkill } from '../shared/composer-menus';
import { routeWorkspaceTurn } from '../electron/workspace-routing';

describe('composer ExoSkills and Abilities menus', () => {
  const payload = {
    exo: [
      { id: 'skill:verified-output', title: 'verified-output', summary: 'Check structured output against expected fields.', origin: 'exoSkill' },
      { id: 'skill:Bad Name', title: 'Bad Name', summary: 'not a valid skill id', origin: 'exoSkill' },
      { id: 'exo:caveman', title: 'caveman', summary: 'catalog entry, not a skill', origin: 'exoCatalog' },
    ],
    forgedRecords: [
      { id: 'a1', title: 'Count TODO comments', summary: 'Counts TODO and FIXME by folder', stage: 'graduated',
        version: '1.0.0', artifactSha256: 'a'.repeat(64), risk: 'readOnly' },
      { id: 'a2', title: 'Half done', summary: 'still in review', stage: 'verified' },
      { id: 'a3', title: 'Tampered', summary: 'artifact changed', stage: 'graduated', invalid: 'hash mismatch' },
    ],
  };

  it('lists installed skills and only the abilities that can run now', () => {
    expect(composerMenus(payload)).toEqual({
      skills: [{ name: 'verified-output', description: 'Check structured output against expected fields.' }],
      abilities: [{ id: 'a1', name: 'Count TODO comments', description: 'Counts TODO and FIXME by folder',
        version: '1.0.0', artifactSha256: 'a'.repeat(64), effect: 'Read-only', inputs: [] }],
    });
    expect(composerMenus(null)).toEqual({ skills: [], abilities: [] });
    expect(composerMenus({ exo: 'nope', forgedRecords: [null, 3] })).toEqual({ skills: [], abilities: [] });
  });

  it('searches across input descriptions and titles and distinguishes approved versions', () => {
    const base = { ...payload.forgedRecords[0], parameters: [{ name: 'ext', type: 'string', description: 'File extension' }] };
    const staged = { ...base, risk: 'reversible', primitives: ['stage_write'], fixtureSha256: 'd'.repeat(64) };
    const { abilities } = composerMenus({ forgedRecords: [
      { ...staged, version: '1.10.0', artifactSha256: 'b'.repeat(64) },
      { ...base, version: '1.2.0' }, { ...base, invalid: 'revoked' }, { ...base, artifactSha256: 'bad digest' },
      { ...staged, fixtureSha256: null }, { ...staged, primitives: ['delete'] },
    ] });
    expect(searchAbilities(abilities, 'EXTENSION todo').map(a => a.version)).toEqual(['1.10.0', '1.2.0']);
    expect(searchAbilities(abilities, 'stages')).toMatchObject([{ effect: 'Stages changes' }]);
    expect(searchAbilities(abilities, 'todo database')).toEqual([]);
    expect(searchAbilities(abilities, '?!')).toEqual([]);
  });

  it('sends a picked skill as the `/exo` request workspace routing already runs', async () => {
    const exo = mkdtempSync(join(tmpdir(), 'exo-'));
    mkdirSync(join(exo, 'skills', 'verified-output'), { recursive: true });
    writeFileSync(join(exo, 'skills', 'verified-output', 'SKILL.md'), '---\nname: verified-output\n---\nCompare every field with the expected value.');
    const noAbilities = async () => ({ ok: true, result: { native: [], forged: [] } }) as never;
    const send = (exoRoot: string) => routeWorkspaceTurn(`[Execution Mode: Auto] ${withSkill('check the API output', 'verified-output')}`, '/tmp', [exoRoot], noAbilities, async () => false);
    try {
      expect(await send(exo)).toMatchObject({ kind: 'agent', skill: { name: 'verified-output', text: expect.stringContaining('Compare every field') } });
      // a skill that is not installed is refused, never guessed
      expect(await send(join(exo, 'missing'))).toMatchObject({ kind: 'local', ok: false, reply: expect.stringContaining('That Exo skill is unavailable') });
    } finally { rmSync(exo, { recursive: true, force: true }); }
    expect(withSkill('plain request', null)).toBe('plain request');
    expect(abilityCommand('Count TODO comments')).toBe('/ability Count TODO comments');
  });
});
