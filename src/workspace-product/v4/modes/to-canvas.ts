/** Puts what was picked in Tools on the open project's Canvas: a card with its picture, its name and where it came from. */
import { islxDesktop } from '../desktop';
import { lookOf, mix, themeNow } from './look';
import type { V4Ctx } from '../model';

export interface Picked { readonly name: string; readonly url?: string; readonly text?: string }

/** Nothing covers it and all of it is in the window. The corners are rounded, so they are tried a little further in. */
function inFullView(el: Element): boolean {
  const { left, right, top, bottom } = el.getBoundingClientRect();
  return [[left + 20, top + 20], [right - 20, top + 20], [left + 20, bottom - 20], [right - 20, bottom - 20]].every(([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-piece]') === el);
}

/** The live preview as it looks now, so a remix keeps its color and size. */
async function preview(name: string): Promise<string | null> {
  const el = [...document.querySelectorAll<HTMLElement>('[data-piece]')].find((e) => e.dataset.piece === name && inFullView(e));
  const desktop = islxDesktop()?.components;
  if (!el || !desktop) return null;
  const { x, y, width, height } = el.getBoundingClientRect();
  return Promise.race([desktop('picture', { x, y, width, height }).catch(() => null), new Promise<null>((done) => setTimeout(done, 1500, null))]);
}

/** For pasted code, and for pages that do not let their picture be taken. */
function drawn({ name, url, text }: Picked): string {
  const canvas = Object.assign(document.createElement('canvas'), { width: 960, height: 600 });
  const g = canvas.getContext('2d')!, { ground, ink } = lookOf(themeNow());
  g.fillStyle = ground; g.fillRect(0, 0, 960, 600);
  g.fillStyle = ink; g.font = '600 44px system-ui'; g.fillText(name, 56, 104, 848);
  g.fillStyle = mix(ink, ground, 0.68); g.font = '22px ui-monospace, monospace';
  (text ?? url ?? '').split('\n').slice(0, 12).forEach((line, i) => g.fillText(line.replace(/\t/g, '  ').slice(0, 64), 56, 172 + i * 34));
  return canvas.toDataURL('image/png');
}

/** False when no project is open. `once`: leaves it alone when the board already has it. */
export async function toCanvas(ctx: V4Ctx, picked: Picked, once = false): Promise<boolean> {
  const desk = islxDesktop();
  const root = ctx.snap.project.repoPath;
  if (!root || root === '.' || !desk?.creativeSaveFile || !desk.createImport) return false;
  const label = [picked.name, picked.url].filter(Boolean).join('\n').slice(0, 400);
  if (once && (await desk.createBoard?.(root))?.some((i) => i.prompt === label)) return true;
  const data = (picked.url ? await desk.components?.('shot', { url: picked.url }).catch(() => null) : await preview(picked.name)) ?? drawn(picked);
  const bytes = Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const file = await desk.creativeSaveFile(root, 'exports', `component-${Date.now().toString(36)}.${data.startsWith('data:image/png') ? 'png' : 'jpg'}`, bytes);
  await desk.createImport(root, file, label);
  return true;
}
