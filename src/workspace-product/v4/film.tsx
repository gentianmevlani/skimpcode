/** A storyboard in the video editor: one shot's words and picture, and the bar that turns pictures into clips. */
import { useEffect, useRef, useState } from 'react';
import { CAMERA_MOVES, type CameraMove, type ShotPlan } from '../../../shared/storyboard';
import type { Clip } from '../../../shared/film-edit';
import { canFilm } from './create-models';
import { islxDesktop, type CreateModel, type ProviderKeys } from './desktop';
import { ComposerSelect } from './ui';

/** What clips of these lengths cost on a model. Null while it is being looked up. */
interface Price { readonly total: number | null; readonly seconds: readonly number[] }
export function useClipPrice(model: string | undefined, seconds: readonly number[]): Price | null {
  const [price, setPrice] = useState<Price | null>(null);
  const lengths = seconds.join();
  useEffect(() => {
    setPrice(null);
    if (!model || !lengths) return undefined;
    let here = true;
    const unlisted = () => { if (here) setPrice({ total: null, seconds }); };
    const asked = islxDesktop()?.createClipPrice?.(model, seconds);
    if (asked) void asked.then((p) => { if (here) setPrice(p); }, unlisted); else unlisted();
    return () => { here = false; };
  }, [model, lengths]);
  return price;
}
const cost = (p: Price | null) => (!p ? '' : p.total === null ? 'price not listed' : p.total === 0 ? 'free' : `about $${p.total.toFixed(2)}`);

export function ShotCard({ n, plan, made, busy, model, onPlan, onRedraw, onMake, onPicture, onClose }: {
  readonly n: number; readonly plan: ShotPlan;
  /** Its picture is a clip already. */
  readonly made: boolean;
  readonly busy: boolean; readonly model: CreateModel | undefined;
  readonly onPlan: (patch: Partial<ShotPlan>) => void; readonly onRedraw: () => void; readonly onMake: () => void;
  readonly onPicture: () => void; readonly onClose: () => void;
}) {
  const [drawn] = useState(plan.picture);
  const price = useClipPrice(model?.id, [plan.seconds]);
  return (
    <div className="sd-box sd-card" data-testid="shot-card">
      <header><b>Shot {n}</b><button type="button" className="btn small" onClick={onClose}>Done</button></header>
      <label><span>Picture</span><textarea rows={2} value={plan.picture} disabled={made} onChange={(e) => onPlan({ picture: e.target.value })} data-testid="shot-picture" /></label>
      <label><span>What happens</span><textarea rows={2} value={plan.action} onChange={(e) => onPlan({ action: e.target.value })} data-testid="shot-action" /></label>
      <div className="sd-opts">
        <ComposerSelect ariaLabel="Camera" title="Camera move" value={plan.camera} options={CAMERA_MOVES.map((m) => ({ id: m.id, label: m.id === 'none' ? 'Any camera move' : m.label, short: m.label }))} onChange={(v) => onPlan({ camera: v as CameraMove })} />
        <ComposerSelect ariaLabel="Length" title="Length" value={String(plan.seconds)} options={[5, 10].map((s) => ({ id: String(s), label: `${s}s` }))} onChange={(v) => onPlan({ seconds: v === '10' ? 10 : 5 })} />
        <span className="sd-gap" />
        {!made && plan.picture !== drawn ? <small>Redraw to see your new words</small> : null}
        {made
          ? <button type="button" className="btn small" disabled={busy} onClick={onPicture}>Back to picture</button>
          : <button type="button" className="btn small" disabled={busy || !plan.picture.trim()} onClick={onRedraw} data-testid="shot-redraw">Redraw</button>}
        <button type="button" className="btn small primary" disabled={busy || !plan.action.trim() || !price} onClick={onMake} data-testid="shot-clip">{made ? 'Make again' : 'Make clip'}{price ? ` · ${cost(price)}` : ''}</button>
      </div>
    </div>
  );
}

export function FilmBar({ stills, waiting, models, keys, model, busy, onModel, onMake }: {
  /** Pictures that are not clips yet. */
  readonly stills: readonly Clip[];
  /** Pictures still being drawn. */
  readonly waiting: number;
  readonly models: readonly CreateModel[]; readonly keys: ProviderKeys | null; readonly model: CreateModel | undefined; readonly busy: boolean;
  readonly onModel: (id: string) => void; readonly onMake: () => void;
}) {
  const ask = useRef<HTMLDialogElement>(null);
  const wanted = stills.map((c) => c.plan!.seconds);
  const price = useClipPrice(model?.id, wanted);
  const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
  const clips = stills.length === 1 ? '1 clip' : `${stills.length} clips`;
  const free = model?.provider === 'codex';
  return (
    <div className="sd-film" data-testid="film-bar">
      <span role="status">{waiting ? `Drawing ${waiting} more ${waiting === 1 ? 'picture' : 'pictures'}…` : `${stills.length} ${stills.length === 1 ? 'picture' : 'pictures'} · ${sum(wanted)}s. Click one to change it.`}</span>
      <ComposerSelect ariaLabel="Clip model" title={model ? `Clips by ${model.label}` : 'Clips by'} value={model?.id ?? ''}
        options={models.map((m) => { const why = canFilm(m, keys); return { id: m.id, label: m.label, ...(why ? { disabled: true, detail: why } : m.provider === 'codex' ? { detail: 'Free, slow camera moves' } : {}) }; })} onChange={onModel} />
      <button type="button" className="btn small primary" disabled={busy || waiting > 0 || !model} onClick={() => ask.current?.showModal()} data-testid="film-make">{stills.length === 1 ? 'Make 1 clip' : `Make all ${clips}`}{price ? ` · ${cost(price)}` : ''}</button>
      <dialog ref={ask} className="sd-ask" aria-label={`Make ${clips}`} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div>
          <h2>Make {clips} with {model?.label}?</h2>
          <p>{free ? 'Slow camera moves over your pictures, made on this Mac. No charge.'
            : price?.total == null ? 'This model’s price is not listed. Your OpenRouter key is charged.' : `About $${price.total.toFixed(2)}, charged to your OpenRouter key.`}</p>
          {price && sum(price.seconds) !== sum(wanted) ? <p>This model makes {[...new Set(price.seconds)].join('s and ')}s clips, so these shots will run {sum(price.seconds)}s, not {sum(wanted)}s.</p> : null}
          <footer>
            <button type="button" className="btn" onClick={() => ask.current?.close()}>Cancel</button>
            <button type="button" className="btn primary" disabled={!price} onClick={() => { ask.current?.close(); onMake(); }} data-testid="film-confirm">Make {clips}</button>
          </footer>
        </div>
      </dialog>
    </div>
  );
}
