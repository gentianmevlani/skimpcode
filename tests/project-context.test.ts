import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addMemory, cursorRules, projectContext, readMemory } from '../electron/project-context';
import { memoryNote } from '../src/workspace-product/v4/memory-panel';

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ctx-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('project context', () => {
  it('gives each lane only the rules files it does not read itself', () => {
    writeFileSync(join(root, 'AGENTS.md'), 'agents rule');
    writeFileSync(join(root, 'CLAUDE.md'), 'claude rule');
    expect(projectContext(root, 'claude')).toContain('agents rule');
    expect(projectContext(root, 'claude')).not.toContain('claude rule');
    expect(projectContext(root, 'codex')).toContain('claude rule');
    expect(projectContext(root, 'codex')).not.toContain('agents rule');
    expect(projectContext(root, 'hosted')).toMatch(/agents rule[\s\S]*claude rule/);
  });

  it('includes always-apply Cursor rules only', () => {
    mkdirSync(join(root, '.cursor', 'rules'), { recursive: true });
    writeFileSync(join(root, '.cursor', 'rules', 'a.mdc'), '---\nalwaysApply: true\n---\nuse tabs');
    writeFileSync(join(root, '.cursor', 'rules', 'b.mdc'), '---\nglobs: "*.py"\nalwaysApply: false\n---\npython only');
    expect(cursorRules(root).map(r => r.body)).toEqual(['use tabs']);
  });

  it('appends memory notes and injects them into every lane', () => {
    expect(projectContext(root, 'claude')).toBe('');
    addMemory(root, 'use pnpm');
    addMemory(root, '  tests  live\nbeside code ');
    expect(readMemory(root)).toMatch(/- use pnpm\n- tests live beside code$/);
    for (const lane of ['claude', 'codex', 'gemini', 'hosted'] as const) expect(projectContext(root, lane)).toContain('- use pnpm');
    expect(() => addMemory(root, '   ')).toThrow();
  });

  it('treats a single "# note" line as a memory, not a heading paste', () => {
    expect(memoryNote('# always run lint')).toBe('always run lint');
    expect(memoryNote('#no space')).toBeNull();
    expect(memoryNote('# Title\n\nbody')).toBeNull();
  });
});
