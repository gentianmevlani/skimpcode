import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { expandSlashCommand, listSlashCommands } from '../electron/slash-commands';

const made: string[] = [];
const dir = () => { const d = mkdtempSync(join(os.tmpdir(), 'slash-')); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('listSlashCommands', () => {
  it('reads project and personal commands; the project one wins a name clash', () => {
    const project = dir();
    const home = dir();
    mkdirSync(join(project, '.claude/commands/frontend'), { recursive: true });
    mkdirSync(join(home, '.claude/commands'), { recursive: true });
    writeFileSync(join(project, '.claude/commands/review.md'), '---\ndescription: Review the diff\nargument-hint: [files]\n---\nReview $ARGUMENTS carefully.');
    writeFileSync(join(project, '.claude/commands/frontend/test.md'), '# Run the UI tests\nRun them.');
    writeFileSync(join(home, '.claude/commands/review.md'), 'Personal review.');
    writeFileSync(join(home, '.claude/commands/standup.md'), 'Write my standup.');

    const list = listSlashCommands(project, home);
    expect(list.map(c => [c.name, c.source])).toEqual([
      ['frontend:test', 'project'], ['review', 'project'], ['standup', 'user'],
    ]);
    expect(list.find(c => c.name === 'review')).toMatchObject({ description: 'Review the diff', argumentHint: '[files]', body: 'Review $ARGUMENTS carefully.' });
    expect(list.find(c => c.name === 'frontend:test')!.description).toBe('Run the UI tests');
  });
});

describe('expandSlashCommand', () => {
  const cmds = [
    { name: 'review', body: 'Review $ARGUMENTS carefully.' },
    { name: 'fix', body: 'Fix issue $1 in $2.' },
    { name: 'standup', body: 'Write my standup.' },
  ];
  it('fills $ARGUMENTS and positional words', () => {
    expect(expandSlashCommand('/review src/a.ts src/b.ts', cmds)).toBe('Review src/a.ts src/b.ts carefully.');
    expect(expandSlashCommand('/fix 42 billing', cmds)).toBe('Fix issue 42 in billing.');
  });
  it('appends the rest when the file has no placeholder', () => {
    expect(expandSlashCommand('/standup', cmds)).toBe('Write my standup.');
    expect(expandSlashCommand('/standup keep it short', cmds)).toBe('Write my standup.\n\nkeep it short');
  });
  it('leaves other prompts alone', () => {
    expect(expandSlashCommand('/unknown x', cmds)).toBeNull();
    expect(expandSlashCommand('please /review this', cmds)).toBeNull();
  });
});
