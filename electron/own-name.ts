import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** What this person goes by: the name git signs their commits with, else their Mac account's. Never sent anywhere. */
export async function readOwnName(home = homedir()): Promise<string> {
  // Read, not asked of git: on a Mac without the developer tools, running git opens Apple's installer.
  const config = await readFile(join(home, '.gitconfig'), 'utf8').catch(() => '');
  const own = /^\s*\[user\]((?:\n(?!\s*\[).*)*)/im.exec(config)?.[1]?.match(/^\s*name\s*=\s*"?(.+?)"?\s*$/im)?.[1];
  if (own) return own.slice(0, 60);
  return new Promise((done) => execFile('id', ['-F'], { timeout: 2000 }, (err, out) => done(err ? '' : out.trim().slice(0, 60))));
}
