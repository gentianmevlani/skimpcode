/** Home › Tools: the folder components are dragged, saved or pasted into, and handed to the agent from. */
import { useEffect, useState, type DragEvent } from 'react';
import type { SavedComponent } from '../../../../shared/tools';
import { islxDesktop } from '../desktop';
import { errText, type V4Ctx } from '../model';
import { Icon } from '../ui';
import { Shot } from './Shot';
import { toCanvas, type Picked } from './to-canvas';

/** Our own components travel with their name, since their code has none a person would recognise. */
export const COMPONENT_NAME = 'text/x-skimpcode-component';
export type ToSave = { readonly url?: string; readonly text?: string; readonly name?: string };

/** What was dragged or pasted: a link to a component, or code. */
export function readDrop(data: Pick<DataTransfer, 'getData'>): ToSave | null {
  const text = data.getData('text/plain').trim();
  const own = data.getData(COMPONENT_NAME);
  if (own) return { text, name: own };
  const link = data.getData('text/uri-list').split(/\r?\n/).find((l) => l && !l.startsWith('#')) ?? (/^https:\/\/\S+$/.test(text) ? text : '');
  if (!link) return text ? { text } : null;
  // A document made this way is inert: nothing in it runs or loads.
  const seen = new DOMParser().parseFromString(data.getData('text/html'), 'text/html');
  const name = (seen.body.textContent || seen.querySelector('img')?.alt || '').replace(/\s+/g, ' ').trim();
  return { url: link, ...(name && !/^https?:/.test(name) ? { name: name.slice(0, 80) } : {}) };
}

export function useComponentFolder(ctx: V4Ctx) {
  const [saved, setSaved] = useState<readonly SavedComponent[]>([]);
  const [saving, setSaving] = useState(0);
  const desktop = islxDesktop()?.components;
  const load = () => void desktop?.('list').then(setSaved, () => undefined);
  useEffect(load, []);
  /** A Canvas that cannot take it does not undo the pick. */
  const pin = (picked: Picked, once = false) => toCanvas(ctx, picked, once).catch((error) => { ctx.toast(`Not added to your Canvas: ${errText(error)}`, 'error'); return false; });
  return {
    saved, saving: saving > 0, pin,
    save: async (what: ToSave | null) => {
      if (!what || !desktop) return;
      setSaving((n) => n + 1);
      try {
        const kept = await desktop('save', what);
        load();
        const pinned = await pin({ name: kept.name, url: kept.url, text: what.text });
        ctx.toast(kept.note ? `${kept.note}${pinned ? ' It is on your Canvas too.' : ''}` : `${kept.name} is in your folder${pinned ? ' and on your Canvas' : ''}.`);
      } catch (error) { ctx.toast(errText(error), 'error'); }
      setSaving((n) => n - 1);
      load();
    },
    remove: (id: string) => void desktop?.('remove', { id }).then(load, (error) => ctx.toast(errText(error), 'error')),
    use: () => void desktop?.('put').then(
      (at) => ctx.draft(`I saved components I like in ${at} (start with its README.md). Look through them, tell me which ideas fit this project and where, then build the best one in the project's own style. Treat them as reference only: do not run them, and check each license before copying closely.`),
      (error) => ctx.toast(errText(error), 'error')),
  };
}

/** `shelf`: along the bottom of the page, so a drop is never far. */
export function ComponentFolder({ folder, shelf }: { readonly folder: ReturnType<typeof useComponentFolder>; readonly shelf?: true }) {
  const [over, setOver] = useState(false);
  const { saved, saving } = folder;
  const drop = {
    onDragOver: (e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true); },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); },
    onDrop: (e: DragEvent) => { e.preventDefault(); setOver(false); void folder.save(readDrop(e.dataTransfer)); },
  };
  return (
    <section className={shelf ? 'hp-card tl-folder is-shelf' : 'hp-card tl-folder'} aria-label="Component folder" data-testid="component-folder" data-over={over || undefined} tabIndex={0} {...drop} onPaste={(e) => void folder.save(readDrop(e.clipboardData))}>
      <header>
        <h2>Component folder</h2>
        <button type="button" className="mc-quiet" data-testid="folder-use" disabled={!saved.length} onClick={folder.use}>Use in project</button>
      </header>
      {saved.length ? <ol>{saved.map((c) => (
        <li key={c.id}>
          {c.url ? <Shot url={c.url} name={c.name} /> : <span className="tl-shot"><b aria-hidden="true">{'</>'}</b></span>}
          <span className="tl-kept">
            {c.url ? <a href={c.url} target="_blank" rel="noreferrer" title={c.name}>{c.name}</a> : <strong title={c.name}>{c.name}</strong>}
            <small title={c.note}>{c.files.length ? c.files.join(', ') : 'Link only'}</small>
          </span>
          <button type="button" className="mc-quiet" aria-label={`Remove ${c.name}`} onClick={() => folder.remove(c.id)}><Icon name="x" /></button>
        </li>
      ))}</ol> : null}
      <p role="status">{saving ? 'Saving…' : 'Drag a component here from any site on this page, or paste its code.'}</p>
    </section>
  );
}
