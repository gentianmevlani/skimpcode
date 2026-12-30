import { expect, it } from 'vitest';
import { buildEnhanceInput, cleanEnhanced } from '../shared/prompt-enhance';

it('gives the model the mode, recent turns and files, last three turns only', () => {
  const input = buildEnhanceInput('do the same for login', {
    projectName: 'app',
    mode: 'Research',
    files: ['src/login.ts'],
    recent: [1, 2, 3, 4].map((n) => ({ prompt: `p${n}`, reply: `r${n}` })),
  });
  expect(input).toContain('Mode: Research');
  expect(input).not.toContain('p1');
  expect(input).toContain('User: p4\nAgent: r4');
  expect(input).toContain('src/login.ts');
  expect(input.endsWith('Message to rewrite:\n<<<\ndo the same for login\n>>>')).toBe(true);
});

it('strips lead-ins, fences, quotes and input markers but leaves real text alone', () => {
  expect(cleanEnhanced("Here's the improved prompt:\n\nFix @a.ts")).toBe('Fix @a.ts');
  expect(cleanEnhanced('```\nFix it\n```')).toBe('Fix it');
  expect(cleanEnhanced('"Fix it"')).toBe('Fix it');
  expect(cleanEnhanced('<<<\nFix it\n>>>')).toBe('Fix it');
  expect(cleanEnhanced('Rename "a" to "b" in @x.ts')).toBe('Rename "a" to "b" in @x.ts');
});
