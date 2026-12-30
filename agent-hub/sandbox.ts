/**
 * The macOS sandbox around everything Jargonaut runs from a task worktree after an agent has edited it:
 * the project's checks, acceptance commands and preview. That code is the agent's until the owner
 * applies it, so it gets its worktree, a private scratch folder and loopback. Nothing else is writable,
 * the owner's credentials are unreadable, and there is no network beyond this Mac's own loopback services.
 *
 * Fails closed: without sandbox-exec the command does not start.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const q = (s: string): string => JSON.stringify(s);
const rx = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } };

/** Credentials and personal data no project check needs. */
const PRIVATE = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.netrc', '.git-credentials', '.claude', '.claude.json', '.codex', '.config/gh', '.config/gcloud', '.azure', '.fly', '.railway',
  'Library/Keychains', 'Library/Application Support', 'Library/Messages', 'Library/Mail', 'Library/Cookies', 'Library/Safari', 'Documents', 'Desktop', 'Downloads', 'Pictures', 'Movies'];

export function verificationProfile(i: { worktree: string; scratch: string; ownerRoot: string; home?: string }): string {
  const home = real(i.home ?? homedir());
  const wt = real(i.worktree), scratch = real(i.scratch), owner = real(i.ownerRoot);
  const hidden = PRIVATE.map((p) => join(home, p));
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* (subpath ${q(wt)}) (subpath ${q(scratch)}) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/") (regex #"^/dev/ttys"))`,
    // The link that tells Jargonaut's own git where this worktree's repository is.
    `(deny file-write* (literal ${q(join(wt, '.git'))}))`,
    `(deny file-read-data ${hidden.map((p) => `(subpath ${q(p)})`).join(' ')})`,
    // Jargonaut's own data or an owner-imported repo on ~/Desktop may live under a private folder; keep the task's copy and owner's .git/node_modules readable.
    `(allow file-read-data (subpath ${q(wt)}) (subpath ${q(scratch)}) (subpath ${q(join(owner, '.git'))}) (subpath ${q(join(owner, 'node_modules'))}))`,
    `(deny file-read-data (regex #"^${rx(owner)}/(.*/)?\\.env[^/]*$"))`,
    '(deny network*)',
    // Bind and inbound only: a `network*` rule on the local address would also match outbound connections to anywhere.
    '(allow network-bind (local ip "localhost:*"))',
    '(allow network-inbound (local ip "localhost:*"))',
    '(allow network-outbound (remote ip "localhost:*"))',
    `(allow network* (local unix-socket (subpath ${q(scratch)})) (remote unix-socket (subpath ${q(scratch)})))`,
    // Ways to have another, unsandboxed process do the work.
    '(deny signal)', '(allow signal (target same-sandbox))',
    '(deny appleevent-send)', '(deny job-creation)', '(deny lsopen)',
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.pasteboard.1") (global-name "com.apple.coreservices.launchservicesd"))',
  ].join('\n');
}

export interface Confined { readonly cmd: string; readonly args: string[]; readonly env: NodeJS.ProcessEnv; dispose(): void }

/** Freehand's shell never shares its provider process, credentials or network. */
export function freehandCommandProfile(worktree: string, scratch: string): string {
  const roots = [worktree, scratch];
  const readable = [...roots, '/System/Library', '/usr/bin', '/usr/lib', '/usr/libexec', '/usr/share', '/bin', '/sbin', '/Library/Developer/CommandLineTools',
    '/opt/homebrew/bin', '/opt/homebrew/lib', '/opt/homebrew/Cellar', '/opt/homebrew/opt', '/opt/homebrew/share'];
  const paths = (dirs: string[]) => dirs.map(dir => `(subpath ${q(dir)})`).join(' ');
  const devices = '(literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (regex #"^/dev/fd/")';
  return [
    '(version 1)', '(allow default)',
    '(deny file-read-data)', '(deny file-write*)',
    `(allow file-read-data (literal "/") ${paths(readable)} ${devices})`,
    `(allow file-write* ${paths(roots)} ${devices})`,
    `(deny file-write* (literal ${q(join(worktree, '.git'))}))`,
    '(deny file-read-data (regex #"(^|/)([.]env([.][^/]*)?|[.]npmrc|[.]netrc|[.]git-credentials|credentials[.]json|secrets?[.](json|ya?ml|toml)|[^/]+[.](pem|key|p12|pfx|keystore))$"))',
    '(deny network*)', '(deny mach-lookup)', '(deny appleevent-send)', '(deny job-creation)', '(deny lsopen)',
    '(deny ipc-posix-shm*)', '(deny ipc-posix-sem)', '(deny process-info*)', '(allow process-info* (target same-sandbox))',
    '(deny signal)', '(allow signal (target same-sandbox))',
  ].join('\n');
}

/** A provider process keeps network access for its own API. Tool commands also use its terminal sandbox. */
export function confineAgentWrites(argv: readonly string[], env: NodeJS.ProcessEnv, worktree: string): Confined {
  if (process.platform !== 'darwin') throw new Error('Jargonaut: this agent needs the macOS sandbox.');
  const wt = real(worktree);
  const scratch = real(mkdtempSync(join(tmpdir(), 'jgn-agent-')));
  // The provider authenticates through the macOS Keychain. Its terminal commands use a second sandbox.
  const privatePaths = PRIVATE.filter(path => path !== 'Library/Keychains')
    .map(path => `(subpath ${q(join(real(homedir()), path))})`).join(' ');
  const profile = [
    '(version 1)', '(allow default)',
    '(deny file-write*)',
    `(allow file-write* (subpath ${q(wt)}) (subpath ${q(scratch)}) (literal "/dev/null") (literal "/dev/zero") (regex #"^/dev/fd/"))`,
    `(deny file-write* (literal ${q(join(wt, '.git'))}))`,
    `(deny file-read-data ${privatePaths})`,
    `(allow file-read-data (subpath ${q(wt)}) (subpath ${q(scratch)}))`,
    '(deny file-read-data (regex #"(^|/)\\.env[^/]*$"))',
    '(deny signal)', '(allow signal (target same-sandbox))',
    '(deny appleevent-send)', '(deny job-creation)', '(deny lsopen)',
  ].join('\n');
  return {
    cmd: '/usr/bin/sandbox-exec', args: ['-p', profile, ...argv], env: { ...env, TMPDIR: scratch },
    dispose: () => { try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Best effort. */ } },
  };
}

/** Wrap one command. Call dispose() once it has exited. */
export function confine(argv: readonly string[], env: NodeJS.ProcessEnv, i: { worktree: string; ownerRoot: string }): Confined {
  if (process.platform !== 'darwin') throw new Error('Jargonaut: verification needs the macOS sandbox.');
  const scratch = real(mkdtempSync(join(tmpdir(), 'jgn-check-')));
  return {
    cmd: '/usr/bin/sandbox-exec',
    args: ['-p', verificationProfile({ ...i, scratch }), ...argv],
    env: { ...env, TMPDIR: scratch, npm_config_cache: join(scratch, 'npm'), npm_config_userconfig: '/dev/null', npm_config_update_notifier: 'false', XDG_CACHE_HOME: join(scratch, 'cache'), GOCACHE: join(scratch, 'go') },
    dispose: () => { try { rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ } },
  };
}
