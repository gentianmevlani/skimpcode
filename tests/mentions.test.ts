import { describe, expect, it } from 'vitest';
import { attachMentions, foldersOf, fuzzyScore, mentionOptions, wantsMention } from '../src/workspace-product/v4/mentions';

describe('composer @-mentions', () => {
  const files = ['src/app/main.ts', 'src/app/routes.ts', 'docs/readme.md', 'tests/main.test.ts'];

  it('ranks basename prefix over a scattered match and lists folders', () => {
    const opts = mentionOptions(files, foldersOf(files), 'main');
    expect(opts[0]!.id).toBe('src/app/main.ts');
    expect(fuzzyScore('src/app/routes.ts', 'sar')).not.toBeNull();
    expect(fuzzyScore('docs/readme.md', 'zz')).toBeNull();
    expect(foldersOf(files)).toEqual(expect.arrayContaining(['src/', 'src/app/', 'docs/', 'tests/']));
  });

  it('offers @diff and @terminal on matching queries', () => {
    expect(mentionOptions(files, [], '').slice(0, 2).map(o => o.token)).toEqual(['@diff', '@terminal']);
    expect(mentionOptions(files, [], 'te')[0]!.token).toBe('@terminal');
  });

  it('attaches live sources only when mentioned as whole tokens', () => {
    expect(wantsMention('fix @terminal, see @diff')).toEqual({ diff: true, terminal: true, codebase: false });
    expect(wantsMention('email me@diffs.io')).toEqual({ diff: false, terminal: false, codebase: false });
    const out = attachMentions('why?', { terminal: 'boom\n' });
    expect(out).toBe('why?\n\n<terminal>\nboom\n</terminal>');
    expect(attachMentions('x', {})).toBe('x');
    expect(attachMentions('x', { diff: '' })).toContain('(no uncommitted changes)');
  });
});

describe('@codebase', () => {
  it('attaches search hits as chunks, or a hint when there is no index', async () => {
    const { attachMentions, wantsMention } = await import('../src/workspace-product/v4/mentions');
    expect(wantsMention('fix login @codebase').codebase).toBe(true);
    const out = attachMentions('q', { codebase: [{ path: 'a.ts', start: 1, end: 3, text: 'x' }] });
    expect(out).toContain('<chunk file="a.ts" lines="1-3">\nx\n</chunk>');
    expect(attachMentions('q', { codebase: [] })).toContain('no index yet');
  });
});
