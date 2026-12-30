import { execFile } from 'node:child_process';

/** Whether the person at the Mac is its owner. An agent that controls the screen can press a button, but has no finger and no password. */
export type TouchOwner = (reason: string) => Promise<boolean>;

const ANSWER_MS = 5 * 60_000;
/** The helper's answer when macOS has nothing to ask for: this Mac has no password. */
const NOTHING_TO_ASK = 2;

/**
 * Asks for Touch ID, or the login password on a Mac without it (native/owner-check.swift), after the user said yes in a
 * dialog that shows what it is about. macOS writes the reason after "SkimpCode is trying to".
 */
export const touchOwner = (helper: string, platform: NodeJS.Platform = process.platform): TouchOwner => (reason) => new Promise((done) => {
  if (platform !== 'darwin') return done(true);
  execFile(helper, [reason], { timeout: ANSWER_MS }, (error) => {
    if (typeof error?.code === 'string') console.warn(`[owner] ${error.message}`); // It is not there, or cannot run.
    done(!error || error.code === NOTHING_TO_ASK);
  });
});
