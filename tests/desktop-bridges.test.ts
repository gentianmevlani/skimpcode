import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const sources = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(join(root, path)).isDirectory()) return /^(design-starter|site-taste|workspace-landings|native|node_modules)$/.test(name) ? [] : sources(path);
  return /\.(ts|mjs)$/.test(name) && !name.startsWith('desktop-preload') ? [path] : [];
});

/** A page that calls a channel nobody handles gets an error, and one that listens to it waits forever. */
it('has something in the main process behind every channel the pages can use', () => {
  const preload = read('islx-commercial/surfaces/desktop-preload.ts');
  const main = [...sources('electron'), ...sources('islx-commercial/surfaces')].map(read).join('\n');
  const words = new Set(main.match(/[A-Za-z_][\w-]*/g));
  // The main process uses some channels through a table of names, as in `channels.handBack`.
  const tables = ['shared/calendar-feeds.ts', 'src/workspace/morf/apps/desktop/shared/agent-browser.ts', 'src/workspace/morf/apps/desktop/shared/execution-api.ts'].map(read).join('\n');
  const served = (channel: string) => {
    const key = tables.match(new RegExp(`(\\w+): '${channel}'`))?.[1];
    return words.has(channel.split(':')[1]!) || (key !== undefined && main.includes(`.${key}`));
  };
  const methods = preload.match(/const WORKSPACE_METHODS = \[([^\]]*)\]/)![1]!.match(/\w+/g)!.map((name) => `workspace:${name}`);
  const channels = [...new Set([...preload.matchAll(/'([\w-]+:[\w-]+)'/g)].map((m) => m[1]!))].filter((c) => !c.startsWith('node:'));
  expect(channels.length).toBeGreaterThan(100);
  expect([...channels, ...methods].filter((channel) => !served(channel))).toEqual([]);
});
