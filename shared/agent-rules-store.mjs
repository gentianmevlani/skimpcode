/**
 * The saved agent rules: ~/.skimpcode/agent-rules.json, beside the user's hooks, where no sandboxed agent can write.
 *
 * The app guards the file: it keeps the rules in memory and undoes what something else loosened. The terminal
 * only follows the file, so it sees at once what the user changes in the app.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { defaultRules, looserChanges, normalizeRules, strictRules, strictest } from './agent-rules.mjs';

const LOOK_MS = 1_000;

export const rulesDir = () => join(os.homedir(), '.skimpcode');

/** Opens the rules in `dir`. With `onTampered` the file is guarded, and it is called when something else loosened it. */
export function openRules(dir = rulesDir(), onTampered = undefined) {
  const file = join(dir, 'agent-rules.json');
  let state = defaultRules();
  let problem = null;
  /** What the file holds as far as this program knows; null while there is none. */
  let known = null;

  const read = () => {
    try { return readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  };
  const load = () => {
    try {
      known = read();
      state = known === null ? defaultRules() : normalizeRules(JSON.parse(known));
      problem = null;
    } catch (err) {
      state = strictRules();
      problem = `The saved rules could not be read (${err.message}). Agents ask about everything until you save the rules again.`;
    }
  };
  const write = (next) => {
    const text = `${JSON.stringify(next, null, 2)}\n`;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    known = text;
    state = next;
    problem = null;
  };

  const guard = () => {
    try {
      const now = read();
      if (now === known) return;
      let outside = null;
      try { outside = now === null ? null : normalizeRules(JSON.parse(now)); } catch { /* unreadable: ours goes back */ }
      const loosened = !outside || looserChanges(state, outside).length > 0;
      if (!loosened) { known = now; state = outside; return; } // stricter only, such as from a second open app
      const both = outside ? strictest(state, outside) : state;
      write(looserChanges(both, state).length ? both : state);
      onTampered();
    } catch { /* tried again at the next look; the rules in memory stay in force */ }
  };

  load();
  // Not fs.watchFile: it misses a change made before its first look at the file.
  const timer = onTampered ? setInterval(guard, LOOK_MS) : null;
  timer?.unref();

  return {
    get() { if (!onTampered) load(); return state; },
    problem: () => problem,
    save(next) { write(normalizeRules(next)); },
    close() { if (timer) clearInterval(timer); },
  };
}
