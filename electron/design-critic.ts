/**
 * Who looks at the pictures of a new page: the company that just wrote it, on the same login, and nobody else.
 * `env` is what that agent ran with. Claude Code and Codex can be handed pictures; every other agent's page gets the measured checks only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnTree } from '../shared/process-tree.mjs';
import type { Critic } from './design-loop.js';

export async function designCritic(providerId: string, stateDir: string, env: NodeJS.ProcessEnv): Promise<Critic | null> {
  const dir = join(stateDir, 'design-eyes');
  if (providerId === 'claude-code' || providerId === 'claude') {
    const { claudeBrain } = await import('./pilot-local-live.js');
    const brain = claudeBrain(dir, (cmd, args, opts) => spawnTree(cmd, args, { ...opts, env }));
    return {
      by: 'Claude',
      look: (pictures, prompt, signal) => {
        const frames = pictures.map((file) => readFileSync(file).toString('base64'));
        return brain(frames.pop() ?? '', prompt, signal, frames);
      },
    };
  }
  if (providerId === 'codex') {
    const { codexRun } = await import('./creative-subscription.js');
    return {
      by: 'Codex',
      look: (pictures, prompt, signal) => codexRun(dir, prompt, signal, 'low', { readOnly: true, ephemeral: true, images: pictures, timeoutMs: 150_000, env }),
    };
  }
  return null;
}
