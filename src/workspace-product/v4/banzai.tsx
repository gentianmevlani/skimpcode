/** The strip on Home about Banzai, our other app: what it adds to the agents here, and one press to connect it. */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import logo from '../../assets/banzai-logo.webp';
import { api, BANZAI, serverOf, type McpServer } from './mcp-settings';
import { errText, type V4Ctx } from './model';
import './banzai.css';

const HIDDEN = 'islx.banzai.hidden';

/** Shown until it is connected or closed (standalone), or as a matched announcement card on Home (`embedded`). */
export function BanzaiBanner({ ctx, embedded = false }: { readonly ctx: V4Ctx; readonly embedded?: boolean }) {
  const [shown, setShown] = useState(embedded);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (localStorage.getItem(HIDDEN)) {
      setShown(false);
      return;
    }
    const mcp = api();
    if (!mcp) {
      setShown(embedded);
      return;
    }
    void (mcp('list') as Promise<McpServer[]>).then((all) => {
      const has = all.some((s) => s.name === BANZAI.name);
      setConnected(has);
      setShown(embedded || !has);
    }, () => undefined);
  }, [embedded]);

  const connect = async () => {
    const mcp = api();
    if (!mcp) return;
    setBusy(true);
    try {
      const server = serverOf(BANZAI, '');
      const { ok } = await mcp('test', server) as { ok: boolean };
      if (!ok) { ctx.toast('Banzai didn’t answer. Check that it is in your Applications folder, then try again.', 'error'); return; }
      const saved = await mcp('list') as McpServer[];
      await mcp('save', [...saved.filter((s) => s.name !== server.name), server]);
      setConnected(true);
      if (!embedded) setShown(false);
      ctx.toast('Banzai is connected. You can turn it off in Settings, under MCP servers.');
    } catch (err) { ctx.toast(errText(err), 'error'); } finally { setBusy(false); }
  };

  if (!shown) return null;
  if (embedded) {
    return (
      <article className="mc-announce-card mc-banzai is-embedded" aria-label="Banzai" data-testid="banzai-banner">
        <img src={logo} width={54} height={54} alt="Banzai" />
        <div className="mc-announce-card__body">
          <div className="mc-announce-card__kicker">
            <span className="mc-pill">{connected ? 'Connected' : 'Companion Mac app'}</span>
          </div>
          <h3>Give your agents hands with Banzai</h3>
          <p>Our other Mac app lets agents read the screen, click, and type across your apps while keeping Send, Pay, and Delete buttons blocked. 25 actions free.</p>
        </div>
        <div className="mc-announce-card__acts">
          {!connected && api() ? (
            <button type="button" className="btn small primary" disabled={busy} onClick={() => void connect()} data-testid="banzai-connect">{busy ? 'Connecting…' : 'Connect'}</button>
          ) : null}
          <a className="btn small" href="https://saybanzai.com/" target="_blank" rel="noreferrer">Get Banzai</a>
          <button type="button" className="mc-quiet" aria-label="Hide this" title="Hide this" onClick={() => { localStorage.setItem(HIDDEN, '1'); setShown(false); }} data-testid="banzai-hide"><X size={15} aria-hidden="true" /></button>
        </div>
      </article>
    );
  }
  return (
    <section className="mc-fleet mc-banzai" aria-label="Banzai" data-testid="banzai-banner">
      <img src={logo} width={52} height={52} alt="" />
      <div>
        <h2>Give your agents hands with Banzai</h2>
        <p>Our other Mac app lets them read the screen, click and type in your apps without asking each time. Send, Pay and Delete buttons stay blocked. 25 actions free, then a Banzai plan.</p>
      </div>
      <a className="btn small" href="https://saybanzai.com/" target="_blank" rel="noreferrer">Get Banzai</a>
      <button type="button" className="btn small primary" disabled={busy} onClick={() => void connect()} data-testid="banzai-connect">{busy ? 'Connecting…' : 'Connect'}</button>
      <button type="button" className="mc-quiet" aria-label="Hide this" title="Hide this" onClick={() => { localStorage.setItem(HIDDEN, '1'); setShown(false); }} data-testid="banzai-hide"><X size={15} aria-hidden="true" /></button>
    </section>
  );
}
