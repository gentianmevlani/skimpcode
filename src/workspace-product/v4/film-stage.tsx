/** The picture of the film, and the handles on the layer that is chosen. */
import { useCallback, useEffect, useRef, useState, type PointerEvent as Press, type ReactNode } from 'react';
import { clipAt, movedTo, placeAt, type CreativeEdit, type Layer } from '../../../shared/film-edit';
import { useFilmDrawn, useFilmStalled, type Box, type FilmPlayer } from './film-player';
import { drag, newId, type Commit } from './timeline';

const NEAR = 0.012;
export function Stage({ edit, player, size, selected, commit, onSelect, onWords, children }: {
  readonly edit: CreativeEdit; readonly player: FilmPlayer; readonly size: readonly [number, number]; readonly selected: string | null; readonly commit: Commit;
  readonly onSelect: (id: string | null) => void; /** Words were double-clicked. */ readonly onWords: () => void; readonly children?: ReactNode;
}) {
  const drawn = useFilmDrawn(player), stalled = useFilmStalled(player);
  const frame = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<{ readonly x: boolean; readonly y: boolean }>({ x: false, y: false });
  const [W, H] = size;
  const canvas = useCallback((c: HTMLCanvasElement | null) => player.show(c), [player]);
  // A canvas that changes size is wiped.
  useEffect(() => player.draw(), [player, W, H]);
  const layer = edit.layers.find((l) => l.id === selected), box = layer && player.boxes.get(layer.id);
  const locked = (l: Layer) => Boolean(edit.rows?.[`L${l.row}`]?.locked);
  const spot = (ev: { readonly clientX: number; readonly clientY: number }) => { const r = frame.current!.getBoundingClientRect(); return { x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height, r }; };
  /** A place on the frame, from the middle of a box and along its sides, in pixels of the film. */
  const inside = (p: { readonly x: number; readonly y: number }, b: Box) => {
    const a = (-b.turn * Math.PI) / 180, dx = (p.x - b.x) * W, dy = (p.y - b.y) * H;
    return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
  };
  const change = (l: Layer, to: Parameters<typeof movedTo>[2], key: string) => commit((e) => ({ ...e, layers: e.layers.map((x) => (x.id === l.id ? movedTo(l, player.time - l.at, to) : x)) }), key);

  const press = (e: Press) => {
    if (e.button !== 0) return;
    const p = spot(e);
    const hit = [...edit.layers].sort((a, b) => b.row - a.row).find((l) => {
      const b = player.boxes.get(l.id);
      if (!b || locked(l)) return false;
      const q = inside(p, b);
      return Math.abs(q.x) <= (b.w * W) / 2 + 4 && Math.abs(q.y) <= (b.h * H) / 2 + 4;
    });
    if (!hit) { onSelect(clipAt(edit.clips, player.time)?.clip.id ?? null); return; }
    onSelect(hit.id);
    player.pause();
    const key = `#${newId()}`, b = player.boxes.get(hit.id)!, since = player.time;
    const together = hit.group ? edit.layers.filter((l) => l.group === hit.group) : [hit];
    drag(e, (dx, dy, ev) => {
      let x = dx / p.r.width, y = dy / p.r.height;
      const cx = !ev.altKey && Math.abs(b.x + x - 0.5) < NEAR, cy = !ev.altKey && Math.abs(b.y + y - 0.5) < NEAR;
      if (cx) x = 0.5 - b.x;
      if (cy) y = 0.5 - b.y;
      setLines({ x: cx, y: cy });
      commit((f) => ({ ...f, layers: f.layers.map((l) => {
        const was = together.find((o) => o.id === l.id);
        if (!was) return l;
        const at = placeAt(was, since - was.at);
        return movedTo(was, since - was.at, { x: at.x + x, y: at.y + y });
      }) }), key);
    }, () => setLines({ x: false, y: false }));
  };
  const resize = (e: Press) => {
    if (!layer || !box) return;
    const from = inside(spot(e), box), far = Math.max(8, Math.hypot(from.x, from.y)), scale = placeAt(layer, player.time - layer.at).scale, key = `#${newId()}`;
    drag(e, (_x, _y, ev) => { const q = inside(spot(ev), box); change(layer, { scale: Math.min(20, Math.max(0.05, (scale * Math.hypot(q.x, q.y)) / far)) }, key); });
  };
  const stretch = (e: Press, side: 'w' | 'h') => {
    if (!layer || !box) return;
    const scale = placeAt(layer, player.time - layer.at).scale, key = `#${newId()}`;
    drag(e, (_x, _y, ev) => { const q = inside(spot(ev), box); const to = Math.max(0.004, (Math.abs(side === 'w' ? q.x : q.y) * 2) / (side === 'w' ? W : H) / scale); commit((f) => ({ ...f, layers: f.layers.map((l) => (l.id === layer.id ? { ...layer, [side]: to } : l)) }), key); });
  };
  const turn = (e: Press) => {
    if (!layer || !box) return;
    const angle = (ev: { readonly clientX: number; readonly clientY: number }) => { const p = spot(ev); return (Math.atan2((p.y - box.y) * H, (p.x - box.x) * W) * 180) / Math.PI; };
    const from = angle(e), was = placeAt(layer, player.time - layer.at).turn, key = `#${newId()}`;
    drag(e, (_x, _y, ev) => {
      let by = angle(ev) - from;
      if (by > 180) by -= 360; else if (by < -180) by += 360;
      const to = was + by, straight = Math.round(to / 45) * 45;
      change(layer, { turn: Math.round(!ev.altKey && Math.abs(to - straight) < 4 ? straight : to) }, key);
    });
  };

  return (
    <div className="fs" style={{ '--shape': W / H } as React.CSSProperties}>
      <div className="fs-frame" ref={frame} onPointerDown={press} onDoubleClick={() => { if (layer?.kind === 'text') onWords(); }} data-testid="film-frame">
        <canvas ref={canvas} width={W} height={H} role="img" aria-label="The film" data-testid="film-canvas" />
        {lines.x ? <i className="fs-line v" /> : null}{lines.y ? <i className="fs-line h" /> : null}
        {layer && box && !locked(layer) ? (
          <div className="fs-box" data-at={drawn} style={{ left: `${(box.x - box.w / 2) * 100}%`, top: `${(box.y - box.h / 2) * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%`, transform: `rotate(${box.turn}deg)` }} data-testid="layer-box">
            {(['nw', 'ne', 'sw', 'se'] as const).map((c) => <i key={c} className={`fs-grip ${c}`} onPointerDown={resize} title="Drag to resize" />)}
            {layer.kind === 'shape' ? <><i className="fs-grip e" onPointerDown={(e) => stretch(e, 'w')} title="Drag to make wider" /><i className="fs-grip s" onPointerDown={(e) => stretch(e, 'h')} title="Drag to make taller" /></> : null}
            <i className="fs-turn" onPointerDown={turn} title="Drag to turn" />
          </div>
        ) : null}
        {children}
      </div>
      {stalled ? <span className="fs-wait" role="status">Loading…</span> : null}
    </div>
  );
}
