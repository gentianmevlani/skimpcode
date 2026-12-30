/* What an agent working on SkimpCode from inside SkimpCode needs to see about the app it runs in (islx_app):
 *
 *  info     which build is running, where it was launched from, when it was built, the macOS menu it has, and which
 *           changed source files are newer than the build (so not in what the user is looking at).
 *  inspect  one element of the SkimpCode window, read-only: computed styles along its ancestors (selection, pointer events,
 *           drag regions), whether text in it can be selected, and the mouse/keyboard/clipboard listeners on it,
 *           the document and the window. For bugs like "I can't select or copy text".
 *
 * Nothing here changes the app. Field values (inputs, textareas) are never read. */
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { app, Menu, type MenuItem, type WebContents } from 'electron';

export interface InspectTarget {
  readonly selector?: string;
  readonly x?: number;
  readonly y?: number;
}

function git(root: string, args: readonly string[]): string {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
  } catch {
    return '';
  }
}

function menuItems(items: readonly MenuItem[], depth = 0): unknown[] {
  return items
    .filter((i) => i.visible !== false)
    .map((i) => ({
      label: i.label || (i.type === 'separator' ? '—' : ''),
      ...(i.role ? { role: i.role } : {}),
      ...(i.accelerator ? { accelerator: i.accelerator } : {}),
      ...(i.enabled === false ? { enabled: false } : {}),
      ...(i.submenu && depth < 2 ? { items: menuItems(i.submenu.items, depth + 1) } : {}),
    }));
}

/** Changed or untracked source files under the build's inputs, with whether each is newer than the running build. */
export function staleSources(repoRoot: string, builtAt: number): { readonly newerThanBuild: string[]; readonly committedSinceBuild: string[] } {
  const inputs = ['electron', 'islx-commercial', 'src', 'packages/islx-mcp', 'shared'];
  const changed = git(repoRoot, ['status', '--porcelain', '--', ...inputs])
    .split('\n')
    .map((l) => l.slice(3).trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  const newerThanBuild = changed.filter((rel) => {
    try {
      return statSync(join(repoRoot, rel)).mtimeMs > builtAt;
    } catch {
      return false;
    }
  });
  const since = new Date(builtAt).toISOString();
  const committedSinceBuild = [...new Set(git(repoRoot, ['log', `--since=${since}`, '--name-only', '--pretty=format:', '--', ...inputs]).split('\n').filter(Boolean))];
  return { newerThanBuild: newerThanBuild.slice(0, 60), committedSinceBuild: committedSinceBuild.slice(0, 60) };
}

export function appInfo(opts: { readonly mainFile: string; readonly repoRoot: string }): unknown {
  let builtAt = 0;
  try {
    builtAt = statSync(opts.mainFile).mtimeMs;
  } catch {
    // unknown build time
  }
  const stale = builtAt ? staleSources(opts.repoRoot, builtAt) : { newerThanBuild: [], committedSinceBuild: [] };
  const menu = Menu.getApplicationMenu();
  return {
    version: app.getVersion(),
    electron: process.versions.electron,
    packaged: app.isPackaged,
    launchedFrom: process.execPath,
    appPath: app.getAppPath(),
    mainFile: opts.mainFile,
    builtAt: builtAt ? new Date(builtAt).toISOString() : null,
    repoRoot: opts.repoRoot,
    repoHead: git(opts.repoRoot, ['rev-parse', '--short', 'HEAD']) || null,
    repoBranch: git(opts.repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) || null,
    // Source that differs from the running build: renderer changes need `pnpm build:desktop` and a restart, like main.
    sourceTimestampHints: stale,
    menu: menu ? menuItems(menu.items) : null,
  };
}

/** Runs in the SkimpCode window (isolated from nothing: it only reads). Returns the target element's description. */
const DESCRIBE = (target: InspectTarget) => `(() => {
  const t = ${JSON.stringify(target)};
  const el = t.selector ? document.querySelector(t.selector)
    : typeof t.x === 'number' && typeof t.y === 'number' ? document.elementFromPoint(t.x, t.y)
    : document.querySelector('.conversation .message-assistant .bubble') || document.activeElement;
  if (!el) return { found: false, reason: t.selector ? 'No element matches ' + t.selector : 'Nothing at that point.' };
  const name = (n) => n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + [...n.classList].slice(0, 4).map((c) => '.' + c).join('');
  const editable = (n) => n.isContentEditable || n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT';
  const styles = (n) => {
    const cs = getComputedStyle(n);
    return {
      userSelect: cs.userSelect || cs.webkitUserSelect,
      webkitUserSelect: cs.webkitUserSelect,
      pointerEvents: cs.pointerEvents,
      appRegion: cs.getPropertyValue('-webkit-app-region') || cs.getPropertyValue('app-region') || 'none',
      cursor: cs.cursor,
    };
  };
  const chain = [];
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) chain.push({ el: name(n), ...styles(n) });
  // Can its text be selected? Try it, then put the user's selection back.
  const sel = getSelection();
  const saved = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  let selectable = null;
  if (sel && !editable(el)) {
    try {
      const r = document.createRange();
      r.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(r);
      selectable = sel.toString().length > 0;
    } catch (e) { selectable = 'error: ' + e.message; }
    sel.removeAllRanges();
    if (saved) sel.addRange(saved);
  }
  const rect = el.getBoundingClientRect();
  return {
    found: true,
    element: name(el),
    editable: editable(el),
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
    selectionWorks: selectable,
    ancestors: chain,
    htmlClass: document.documentElement.className,
    activeElement: document.activeElement ? name(document.activeElement) : null,
    currentSelectionLength: sel ? sel.toString().length : 0,
  };
})()`;

const LISTENER_TYPES = new Set(['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'selectstart', 'selectionchange', 'keydown', 'keyup', 'keypress', 'copy', 'cut', 'paste', 'contextmenu', 'dragstart', 'beforeinput']);

/** Listeners on the element, document and window, from the Chrome DevTools protocol (unavailable while DevTools is open). */
async function listeners(wc: WebContents, elementExpr: string): Promise<unknown> {
  const dbg = wc.debugger;
  let attached = false;
  try {
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
      attached = true;
    }
    const out: Record<string, unknown[]> = {};
    for (const [label, expression] of [['element', elementExpr], ['document', 'document'], ['window', 'window']] as const) {
      const { result } = (await dbg.sendCommand('Runtime.evaluate', { expression, objectGroup: 'islx-inspect' })) as { result: { objectId?: string } };
      if (!result.objectId) continue;
      const { listeners: found } = (await dbg.sendCommand('DOMDebugger.getEventListeners', { objectId: result.objectId })) as {
        listeners: { type: string; useCapture: boolean; passive: boolean; once: boolean; handler?: { description?: string } }[];
      };
      out[label] = found
        .filter((l) => LISTENER_TYPES.has(l.type))
        .map((l) => ({ type: l.type, capture: l.useCapture, passive: l.passive, once: l.once }));
    }
    await dbg.sendCommand('Runtime.releaseObjectGroup', { objectGroup: 'islx-inspect' });
    return out;
  } catch (err) {
    return { unavailable: err instanceof Error ? err.message : String(err) };
  } finally {
    if (attached) {
      try {
        dbg.detach();
      } catch {
        // already detached
      }
    }
  }
}

export async function inspectUi(wc: WebContents, target: InspectTarget): Promise<unknown> {
  const description = (await wc.executeJavaScript(DESCRIBE(target), true)) as { found?: boolean };
  if (!description?.found) return description;
  const t = JSON.stringify(target);
  const elementExpr = `(() => { const t = ${t}; return t.selector ? document.querySelector(t.selector) : typeof t.x === 'number' && typeof t.y === 'number' ? document.elementFromPoint(t.x, t.y) : document.querySelector('.conversation .message-assistant .bubble') || document.activeElement; })()`;
  return { ...description, listeners: await listeners(wc, elementExpr) };
}
