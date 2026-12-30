import { beforeEach, expect, it, vi } from 'vitest';
import { forgetProject, knownProjects, rememberProject, removedProjects } from '../src/workspace-product/v4/projects';

const open = (repoPath: string) => rememberProject({ repoPath, name: repoPath.slice(1), branch: 'main' } as never);
beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } });
});

it('a project taken off the list stays off, even one known only from its conversations, until it is opened again', () => {
  open('/a'); open('/b');
  forgetProject('/a'); forgetProject('/only-in-chats');
  expect(knownProjects().map((p) => p.repoPath)).toEqual(['/b']);
  expect([...removedProjects()].sort()).toEqual(['/a', '/only-in-chats']);
  open('/c');
  expect(removedProjects().has('/a')).toBe(true);
  open('/a');
  expect(knownProjects().map((p) => p.repoPath)).toEqual(['/a', '/c', '/b']);
  expect(removedProjects().has('/a')).toBe(false);
});
