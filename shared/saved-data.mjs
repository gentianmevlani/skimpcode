/**
 * Files that hold what someone made or chose. A damaged one is moved aside and reported, never written over, and a save
 * replaces the file in one step, so a crash leaves the old copy and not half of a new one.
 *
 * Not for caches: those can be made again, so losing one is nothing to report.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Files that are there but could not be opened, so nobody knows what a save would destroy. */
const unopened = new Set();
let listener = null;
let untold = [];

/** Who tells the user. Problems from before anyone listened come first. Null stops it. */
export function onSavedDataProblem(tell) {
  listener = tell;
  if (tell) untold.splice(0).forEach((message) => tell(message));
}

export function savedDataProblem(message) {
  if (listener) return listener(message);
  untold.push(message);
  console.warn(`[saved-data] ${message}`);
}

/**
 * The saved value, or null when there is none to use. `what` names it for the user, as in "your saved chats", and
 * `valid` says whether the value has the right shape.
 */
export function readSaved(file, what, valid = isObject) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    const missing = err.code === 'ENOENT' || err.code === 'ENOTDIR';
    if (!missing && !unopened.has(file)) savedDataProblem(`SkimpCode could not open your saved ${what} (${err.code}), so it saves nothing over them. They are in ${file}`);
    if (missing) unopened.delete(file);
    else unopened.add(file);
    return null;
  }
  unopened.delete(file);
  try {
    const value = JSON.parse(text);
    if (valid(value)) return value;
  } catch {
    /* damaged */
  }
  const kept = `${file}.damaged-${Date.now()}`;
  try {
    renameSync(file, kept);
  } catch (err) {
    unopened.add(file);
    savedDataProblem(`The file with your saved ${what} is damaged and could not be moved aside (${err.code}), so SkimpCode saves nothing over it. It is ${file}`);
    return null;
  }
  savedDataProblem(`The file with your saved ${what} was damaged, so SkimpCode started a new one. The damaged file is kept as ${kept}`);
  return null;
}

/** Replaces the file, or throws and leaves it as it was. Only this user may read it unless `mode` says otherwise. */
export function writeSaved(file, value, { mode = 0o600, indent = 2 } = {}) {
  if (unopened.has(file)) throw new Error(`${file} could not be opened, so nothing was saved over it.`);
  let target = file;
  try {
    target = realpathSync(file); // a link, for example into a dotfiles folder, stays a link
  } catch {
    /* not there yet */
  }
  mkdirSync(dirname(target), { recursive: true, mode: mode === 0o600 ? 0o700 : 0o777 });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(value, null, indent)}\n`, { mode, flag: 'wx' });
    renameSync(temp, target);
  } catch (err) {
    try {
      unlinkSync(temp);
    } catch {
      /* nothing was written */
    }
    throw err;
  }
}
